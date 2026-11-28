import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createAgent } from "./agent.ts";
import { createApp } from "./app.ts";
import { runTaskPlan } from "./task-harness.ts";
import { createJsonTaskStore } from "./task-store.ts";
import { openLocalWorkspace } from "./workspace.ts";

async function temp(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "todo-tools-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
const create = (title: string) => ({ tool: "create", arguments: { title } });

test("Harness 先校验整批参数和工具授权，再允许写入", async (t) => {
  const tasks = createJsonTaskStore(join(await temp(t), "tasks.json"));
  for (const [invalid, code] of [
    [{ tool: "__proto__", arguments: {} }, "UNKNOWN_TOOL"],
    [create(" "), "INVALID_ARGUMENT"],
  ] as const) {
    const receipt = runTaskPlan(tasks, { steps: [create("买水"), invalid] });
    assert.equal(receipt.status, "error");
    assert.equal(receipt.committed, false);
    if (receipt.status === "error") {
      assert.equal(receipt.error.code, code);
      assert.equal(receipt.error.step, 2);
    }
  }
  assert.deepEqual(tasks.list(), []);
});

test("执行阶段目标不存在时保持原清单；成功回执来自落盘结果", async (t) => {
  const tasks = createJsonTaskStore(join(await temp(t), "tasks.json"));
  const initial = tasks.create("取快递");
  const failed = runTaskPlan(tasks, {
    steps: [
      { tool: "complete", arguments: { id: initial.id } },
      { tool: "delete", arguments: { id: "missing" } },
    ],
  });
  assert.equal(failed.status, "error");
  assert.equal(failed.committed, false);
  assert.deepEqual(tasks.list(), [initial]);
  const result = runTaskPlan(tasks, {
    steps: [
      { tool: "complete", arguments: { id: initial.id } },
      { tool: "list", arguments: {} },
    ],
  });
  assert.equal(result.status, "ok");
  assert.equal(result.committed, true);
  if (result.status === "ok") {
    assert.equal(result.verified, true);
    assert.equal(result.steps[1].tasks[0].done, true);
  }
  assert.equal(tasks.list()[0].done, true);
});

test("回读不可确认时工具不返回成功", async (t) => {
  const base = createJsonTaskStore(join(await temp(t), "tasks.json"));
  const result = runTaskPlan({ ...base, list: () => [] }, { steps: [create("寄材料")] });
  assert.equal(result.status, "error");
  assert.equal(result.committed, "unconfirmed");
  if (result.status === "error") assert.equal(result.error.code, "READBACK_MISMATCH");
});

test("真实 MCP stdio 发现工具并与网页聊天读取同一工作区", async (t) => {
  const root = await temp(t);
  const defaults = createJsonTaskStore(join(root, "default.json"));
  const replyFor = (tasks: typeof defaults) => createAgent(tasks, async () => ({ action: "list" }));
  const app = createApp({
    tasks: defaults,
    reply: replyFor(defaults),
    workspace: {
      path: root,
      open(directory) {
        const opened = openLocalWorkspace(directory);
        const tasks = createJsonTaskStore(opened.taskFile);
        return { path: opened.path, tasks, reply: replyFor(tasks) };
      },
    },
  });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server[Symbol.asyncDispose]());
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  const workspace = join(root, "MCP 测试");
  const client = new Client({ name: "xiaoming-test", version: "1" });
  t.after(() => client.close());
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve("server/mcp.ts"), "--url", origin, "--workspace", workspace],
      stderr: "pipe",
    }),
  );
  const { tools } = await client.listTools();
  assert.equal(tools.length, 12);
  const caps = await client.callTool({ name: "todo_capabilities", arguments: {} });
  assert.equal(caps.isError, false);
  const set = await client.callTool({
    name: "todo_set_preferences",
    arguments: { topics: ["喝咖啡", "浏览短视频"], blocked: true },
  });
  assert.equal(set.isError, false);
  const listed = await client.callTool({ name: "todo_list_preferences", arguments: {} });
  assert.match(JSON.stringify(listed.structuredContent), /浏览短视频/);
  const invalidPreference = await client.callTool({
    name: "todo_set_preferences",
    arguments: { topics: [], blocked: true },
  });
  assert.equal(invalidPreference.isError, true);
  assert.ok(tools.some((tool) => tool.name === "todo_run_plan"));
  const created = await client.callTool({ name: "todo_create", arguments: { title: "核对单据" } });
  assert.equal(created.isError, false);
  const receipt = created.structuredContent;
  assert.ok(
    receipt && typeof receipt === "object" && "verified" in receipt && receipt.verified === true,
  );
  const invalid = await client.callTool({ name: "todo_create", arguments: { title: " " } });
  assert.equal(invalid.isError, true);
  const rejected = await client.callTool({
    name: "todo_run_plan",
    arguments: { steps: [create("备份目录"), { tool: "delete", arguments: { id: "missing" } }] },
  });
  assert.equal(rejected.isError, true);
  const select = await fetch(origin + "/api/workspace", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ directory: workspace }),
  });
  const { id } = await select.json();
  const response = await fetch(origin + "/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", "x-todo-workspace": id },
    body: JSON.stringify({ messages: [{ role: "user", content: "有什么待办？" }] }),
  });
  const { reply } = await response.json();
  assert.match(reply, /核对单据/);
  assert.doesNotMatch(reply, /备份目录/);
  assert.deepEqual(defaults.list(), []);
});

test("子任务按父 ID 聚合，支持部分完成、重开、拒绝重复及保留子项", async (t) => {
  const dir = await temp(t);
  const store = createJsonTaskStore(join(dir, "tasks.json"));
  const run = (tool: string, args: Record<string, unknown>) =>
    runTaskPlan(store, { steps: [{ tool, arguments: args }] });
  const args = {
    groupTitle: "客户演示",
    items: [{ title: "拿样机" }, { title: "问前台能否投屏", priority: "高", effort: "小" }],
  };
  assert.equal(run("add_subtasks", args).status, "ok");
  const [p, a, b] = store.list();
  assert.equal(b.parentId, p.id);
  assert.equal(b.priority, "高");
  assert.equal(b.effort, "小");
  assert.equal(run("add_subtasks", args).status, "error");
  assert.equal(store.list().length, 3);
  assert.equal(run("complete", { id: a.id }).status, "ok");
  assert.deepEqual(
    store.list().map((t) => t.done),
    [false, true, false],
  );
  assert.equal(run("complete", { id: b.id }).status, "ok");
  assert.deepEqual(
    store.list().map((t) => t.done),
    [true, true, true],
  );
  assert.equal(run("reopen", { id: b.id }).status, "ok");
  assert.deepEqual(
    store.list().map((t) => t.done),
    [false, true, false],
  );
  assert.equal(run("delete", { id: p.id }).status, "ok");
  assert.deepEqual(
    store.list().map((t) => t.parentId),
    [undefined, undefined],
  );
});
