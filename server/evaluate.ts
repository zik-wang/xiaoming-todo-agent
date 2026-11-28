import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type { ChatMessage } from "../shared/chat.ts";
import { createAgent } from "./agent.ts";
import { createApp } from "./app.ts";
import {
  challengeCases,
  compositionCases,
  contextCases,
  conversationCases,
  extraCases,
  longInputCases,
  officialCase,
  workflowCases,
  type TaskState,
} from "./eval-cases.ts";
import { createJsonModel, getModelConfig } from "./model.ts";
import { createJsonTaskStore } from "./task-store.ts";

async function startService(filename: string, plan: ReturnType<typeof createJsonModel>) {
  const tasks = createJsonTaskStore(filename);
  const reply = createAgent(tasks, plan, () => new Date(2026, 10, 26, 12));
  const server = createApp({ tasks, reply }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    close: () => server[Symbol.asyncDispose](),
    async request(path: string, data?: unknown, method = data === undefined ? "GET" : "POST") {
      const response = await fetch(
        origin + path,
        data === undefined
          ? { method }
          : {
              method,
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(data),
            },
      );
      assert.ok(response.ok, `${path} HTTP ${response.status}`);
      return response.status === 204 ? undefined : response.json();
    },
  };
}

async function run() {
  const args = process.argv.slice(2);
  const json = args.includes("--json");
  const requested = args.find((arg) => !arg.startsWith("--"));
  const config = getModelConfig(requested);
  if (!config.configured) {
    const key = config.provider === "siliconflow" ? "SILICONFLOW_API_KEY" : "DEEPSEEK_API_KEY";
    throw new Error(`缺少 ${key}，无法运行真实模型评测。`);
  }
  const plan = createJsonModel(config.provider, config.model);
  const cases = args.includes("--core")
    ? [officialCase]
    : args.includes("--composition")
      ? compositionCases
      : args.includes("--workflow")
        ? workflowCases
        : args.includes("--challenge")
          ? challengeCases
          : args.includes("--context")
            ? [...contextCases, ...conversationCases, ...longInputCases]
            : [
                officialCase,
                ...extraCases,
                ...challengeCases,
                ...workflowCases,
                ...compositionCases,
                ...contextCases,
                ...conversationCases,
                ...longInputCases,
              ];
  let passed = 0;
  let passedTurns = 0;
  const report: {
    name: string;
    plannedTurns: number;
    passed: boolean;
    turns: {
      user: string;
      expected: { tasks: TaskState[]; reply: string[]; excludes: string[]; ordered: string[] };
      actual?: { tasks: TaskState[]; reply: string };
      durationMs?: number;
      error?: string;
    }[];
    error?: string;
  }[] = [];
  if (!json) console.log(`${config.provider} / ${config.model} · 真实模型评测`);

  for (const scenario of cases) {
    const result: (typeof report)[number] = {
      name: scenario.name,
      plannedTurns: scenario.turns.length,
      passed: false,
      turns: [],
    };
    report.push(result);
    const directory = await mkdtemp(join(tmpdir(), "todo-eval-"));
    const filename = join(directory, "tasks.json");
    let service: Awaited<ReturnType<typeof startService>> | undefined;
    const messages: ChatMessage[] = [];
    try {
      service = await startService(filename, plan);
      const seededIds: string[] = [];
      for (const task of scenario.initial ?? []) {
        const { done, ...fields } = typeof task === "string" ? { title: task, done: false } : task;
        const { id } = (await service.request("/api/tasks", fields)) as { id: string };
        seededIds.push(id);
        if (done) await service.request(`/api/tasks/${id}`, { done }, "PATCH");
      }
      for (const turn of scenario.turns) {
        const turnResult: (typeof result.turns)[number] = {
          user: turn.user,
          expected: {
            tasks: turn.tasks,
            reply: turn.reply,
            excludes: turn.excludes ?? [],
            ordered: turn.ordered ?? [],
          },
        };
        result.turns.push(turnResult);
        try {
          if (turn.restart) {
            await service.close();
            service = undefined;
            service = await startService(filename, plan);
            messages.length = 0;
          }
          if (turn.removeBefore !== undefined) {
            const id = seededIds[turn.removeBefore];
            assert.ok(id, "评测数据未配置对应的初始任务");
            await service.request(`/api/tasks/${id}`, undefined, "DELETE");
          }
          messages.push({ role: "user", content: turn.user });
          const started = performance.now();
          const { reply } = (await service.request("/api/chat", { messages })) as { reply: string };
          const elapsed = Math.round(performance.now() - started);
          const tasks = (await service.request("/api/tasks")) as {
            title: string;
            done: boolean;
            dueDate?: string;
          }[];
          turnResult.actual = {
            tasks: tasks.map(({ title, done, dueDate }) =>
              dueDate ? [title, done, dueDate] : [title, done],
            ),
            reply,
          };
          turnResult.durationMs = elapsed;
          assert.deepEqual(
            turnResult.actual.tasks,
            turn.tasks,
            `回复与任务状态核对失败。回复：${JSON.stringify(reply)}`,
          );
          assert.doesNotMatch(reply, /模型暂时无法|没能识别这条操作/);
          for (const expected of turn.reply) {
            assert.ok(
              reply.includes(expected),
              `应包含「${expected}」，实际为 ${JSON.stringify(reply)}`,
            );
          }
          for (const unwanted of turn.excludes ?? []) {
            assert.ok(
              !reply.includes(unwanted),
              `回复应省略「${unwanted}」，实际为 ${JSON.stringify(reply)}`,
            );
          }
          let position = 0;
          for (const fragment of turn.ordered ?? []) {
            const found = reply.indexOf(fragment, position);
            assert.ok(found >= 0, `回复顺序不符。缺少后续片段「${fragment}」`);
            position = found + fragment.length;
          }
          messages.push({ role: "assistant", content: reply });
          passedTurns++;
          if (!json) console.log(`  PASS ${elapsed}ms ${turn.user} → ${JSON.stringify(reply)}`);
        } catch (error) {
          turnResult.error = String(error);
          if (!json) console.error(`  FAIL ${turn.user}`);
          throw error;
        }
      }
      passed++;
      result.passed = true;
      if (!json) console.log(`PASS ${scenario.name}`);
    } catch (error) {
      result.error = String(error);
      if (!json) console.error(`FAIL ${scenario.name}\n${result.error}`);
    } finally {
      await service?.close();
      await rm(directory, { recursive: true, force: true });
    }
  }
  const totalTurns = cases.reduce((total, scenario) => total + scenario.turns.length, 0);
  if (json) {
    console.log(
      JSON.stringify(
        {
          schemaVersion: 1,
          provider: config.provider,
          model: config.model,
          passed,
          totalCases: cases.length,
          passedTurns,
          totalTurns,
          cases: report,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`通过 ${passed}/${cases.length} 组，${passedTurns}/${totalTurns} 轮`);
  }
  if (passed !== cases.length) process.exitCode = 1;
}

run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
