import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cases, type DateHint, type Row } from "./ordinary-cases.ts";

const origin = new URL(process.argv[2] || "http://127.0.0.1:3000");
assert.ok(origin.protocol === "http:" && ["127.0.0.1", "localhost"].includes(origin.hostname));
const output = resolve(process.argv[3] || "ordinary-report.json");
assert.equal(cases.length, 100);
assert.equal(new Set(cases.map((test) => test.input)).size, 100);
const root = await mkdtemp(join(tmpdir(), "xiaoming-ordinary-"));
const now = new Date();
const offsets: Record<string, number> = {
  today: 0,
  tomorrow: 1,
  day_after_tomorrow: 2,
  yesterday: -1,
};

function dateOf(hint: DateHint | undefined) {
  if (!hint || !Object.hasOwn(offsets, hint)) return hint;
  const date = new Date(now);
  date.setDate(date.getDate() + offsets[hint]);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((value) => String(value).padStart(2, "0"))
    .join("-");
}
function normalize(text: string) {
  return text.replace(/[\p{P}\p{Z}\s]+/gu, "").toLowerCase();
}
function matches(title: string, expected: string) {
  return expected
    .split("|")
    .some((alternative) => normalize(title).includes(normalize(alternative)));
}
interface Task {
  title: string;
  done: boolean;
  dueDate?: string;
}
function expectations(rows: Row[]): Task[] {
  return rows.map(([title, done = false, hint]) => ({
    title,
    done,
    ...(hint ? { dueDate: dateOf(hint) } : {}),
  }));
}
class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
async function api<T>(path: string, data?: unknown, workspaceId?: string): Promise<T> {
  const headers = new Headers();
  if (data !== undefined) headers.set("Content-Type", "application/json");
  if (workspaceId) headers.set("X-Todo-Workspace", workspaceId);
  const response = await fetch(new URL(path, origin), {
    method: data === undefined ? "GET" : "POST",
    headers,
    body: data === undefined ? undefined : JSON.stringify(data),
    signal: AbortSignal.timeout(55_000),
  });
  if (!response.ok) throw new RequestError(response.status, (await response.text()).slice(0, 250));
  return response.json() as Promise<T>;
}

async function test(index: number) {
  const scenario = cases[index];
  const expected = expectations(scenario.expected);
  const record = {
    id: index + 1,
    category: scenario.category,
    input: scenario.input,
    seed: expectations(scenario.seed),
    expected,
    replyIncludes: scenario.includes,
    replyExcludes: scenario.excludes,
    passed: false,
    actual: [] as Task[],
    reply: "",
    failure: "",
    failureType: "" as "" | "request" | "behavior",
    elapsedMs: 0,
  };
  let phase: "request" | "behavior" = "request";
  const start = performance.now();
  try {
    const { id } = await api<{ id: string }>("/api/workspace", {
      directory: join(root, String(index + 1)),
    });
    for (const [title, done, due] of scenario.seed) {
      const created = await api<{ id: string }>(
        "/api/tasks",
        { title, ...(due ? { dueDate: dateOf(due) } : {}) },
        id,
      );
      if (done) {
        const response = await fetch(new URL("/api/tasks/" + created.id, origin), {
          method: "PATCH",
          headers: { "content-type": "application/json", "x-todo-workspace": id },
          body: '{"done":true}',
          signal: AbortSignal.timeout(6000),
        });
        if (!response.ok)
          throw new RequestError(response.status, "could not seed a completed task");
      }
    }
    const { reply } = await api<{ reply: string }>(
      "/api/chat",
      { messages: [{ role: "user", content: scenario.input }] },
      id,
    );
    record.reply = reply;
    const tasks = await api<Task[]>("/api/tasks", undefined, id);
    record.actual = tasks.map(({ title, done, dueDate }) => ({
      title,
      done,
      ...(dueDate ? { dueDate } : {}),
    }));
    phase = "behavior";
    assert.equal(record.actual.length, expected.length, "任务数量不一致");
    for (const [position, target] of expected.entries()) {
      const actual = record.actual[position];
      assert.ok(
        matches(actual.title, target.title),
        "任务标题不匹配：" + actual.title + " / " + target.title,
      );
      assert.equal(actual.done, target.done, "完成状态不一致");
      assert.equal(actual.dueDate, target.dueDate, "截止日期不一致");
    }
    assert.doesNotMatch(reply, /模型暂时无法|没能识别这条操作/, "回复显示没有执行成功");
    for (const fragment of scenario.includes)
      assert.ok(reply.includes(fragment), "回复缺少：" + fragment);
    for (const fragment of scenario.excludes)
      assert.ok(!reply.includes(fragment), "回复不应包含：" + fragment);
    record.passed = true;
  } catch (error) {
    record.failureType = phase;
    record.failure =
      error instanceof RequestError ? "HTTP " + error.status + " " + error.message : String(error);
  } finally {
    record.elapsedMs = Math.round(performance.now() - start);
  }
  return record;
}

const records: Awaited<ReturnType<typeof test>>[] = [];
let next = 0;
let finished = 0;
await Promise.all(
  Array.from({ length: 5 }, async () => {
    while (next < cases.length) {
      const index = next++;
      records[index] = await test(index);
      finished++;
      if (finished % 10 === 0) console.error("已测试 " + finished + "/100");
    }
  }),
);
const categories = Object.fromEntries(
  [...new Set(cases.map((scenario) => scenario.category))].map((category) => {
    const subset = records.filter((record) => record.category === category);
    return [
      category,
      { passed: subset.filter((record) => record.passed).length, total: subset.length },
    ];
  }),
);
const summary = {
  schemaVersion: 1,
  startedForLocalDate: dateOf("today"),
  total: records.length,
  passed: records.filter((record) => record.passed).length,
  requestFailures: records.filter((record) => record.failureType === "request").length,
  behaviorFailures: records.filter((record) => record.failureType === "behavior").length,
  categories,
};
await writeFile(output, JSON.stringify({ ...summary, records }, null, 2) + "\n");
console.log(JSON.stringify(summary, null, 2));
if (summary.passed !== summary.total) process.exitCode = 1;
