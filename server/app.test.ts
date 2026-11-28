import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ChatMessage } from "../shared/chat.ts";
import { ModelUnavailableError } from "./agent.ts";
import { createApp } from "./app.ts";
import { createJsonTaskStore } from "./task-store.ts";
import { emitTrace } from "./trace.ts";

async function startTestApp(
  t: TestContext,
  customReply?: (messages: ChatMessage[]) => Promise<string>,
) {
  const directory = await mkdtemp(join(tmpdir(), "todo-agent-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = join(directory, "tasks.json");
  const conversations: ChatMessage[][] = [];
  const app = createApp({
    tasks: createJsonTaskStore(filename),
    async reply(messages) {
      conversations.push(messages);
      return customReply ? customReply(messages) : "收到";
    },
  });

  const server = app.listen(0, "127.0.0.1");
  t.after(() => server[Symbol.asyncDispose]());
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;

  async function request(method: string, path: string, body?: unknown) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return {
      status: response.status,
      body: response.status === 204 ? null : await response.json(),
    };
  }

  return { request, conversations, filename, port };
}

test("两个并发流的思考事件各归本轮，模型中断有明确结束帧", async (t) => {
  const { port } = await startTestApp(t, async (messages) => {
    const label = messages.at(-1)!.content;
    emitTrace({ type: "phase", label: "解析操作" });
    await new Promise((resolve) => setTimeout(resolve, 3));
    emitTrace({ type: "thinking", text: label });
    if (label === "失败") throw new ModelUnavailableError("本次中断");
    return "收到";
  });
  await Promise.all(
    ["正常", "失败"].map(async (label) => {
      const res = await fetch("http://127.0.0.1:" + port + "/api/chat", {
        method: "POST",
        headers: { Accept: "application/x-ndjson", "content-type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: label }] }),
      });
      const frames = (await res.text())
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.deepEqual(frames, [
        { type: "phase", label: "解析操作" },
        { type: "thinking", text: label },
        label === "失败"
          ? { type: "error", message: "本次中断" }
          : { type: "answer", reply: "收到" },
      ]);
    }),
  );
});

test("任务 API 可以创建、列出、修改和删除任务", async (t) => {
  const { request } = await startTestApp(t);
  const collection = "/api/tasks";
  assert.deepEqual(await request("GET", collection), { status: 200, body: [] });

  const created = await request("POST", collection, { title: " 买牛奶 " });
  assert.equal(created.status, 201);
  const task = created.body;
  assert.equal(typeof task.id, "string");
  assert.deepEqual(task, { id: task.id, title: "买牛奶", done: false });

  const item = collection + "/" + task.id;
  const completed = await request("PATCH", item, { done: true });
  assert.deepEqual(completed, { status: 200, body: { ...task, done: true } });
  const renamed = await request("PATCH", item, { title: "买面包" });
  assert.deepEqual(renamed, { status: 200, body: { ...task, title: "买面包", done: true } });
  assert.deepEqual((await request("GET", collection)).body, [renamed.body]);

  assert.deepEqual(await request("DELETE", item), { status: 204, body: null });
  assert.deepEqual((await request("GET", collection)).body, []);
});

test("任务 API 拒绝无效输入并区分不存在的任务", async (t) => {
  const { request } = await startTestApp(t);
  assert.equal((await request("POST", "/api/tasks", { title: " " })).status, 400);
  assert.equal((await request("PATCH", "/api/tasks/missing", {})).status, 400);
  assert.equal((await request("PATCH", "/api/tasks/missing", { done: true })).status, 404);
  assert.equal((await request("DELETE", "/api/tasks/missing")).status, 404);
});

test("更新已有 JSON 清单时保留其他任务和扩展字段", async (t) => {
  const { request, filename } = await startTestApp(t);
  const first = { id: "a", title: "买牛奶", done: false, priority: 1 };
  const second = { id: "b", title: "取快递", done: false };
  await writeFile(filename, JSON.stringify([first, second]));

  assert.equal((await request("PATCH", "/api/tasks/a", { done: true })).status, 200);
  assert.deepEqual(createJsonTaskStore(filename).list(), [{ ...first, done: true }, second]);
});

test("聊天 API 只将有效的完整对话传给智能体，并返回其回复", async (t) => {
  const { request, conversations } = await startTestApp(t);
  const messages = [
    { role: "user", content: "你好" },
    { role: "assistant", content: "你好！" },
    { role: "user", content: "今天有哪些待办？" },
  ];
  const valid = await request("POST", "/api/chat", { messages });
  assert.deepEqual(valid, { status: 200, body: { reply: "收到" } });

  const invalid = await request("POST", "/api/chat", { messages: messages.slice(0, 2) });
  assert.equal(invalid.status, 400);
  assert.deepEqual(conversations, [messages]);
});

test("模型不可用返回 503，任务 API 仍可读取已保存的清单", async (t) => {
  const { request } = await startTestApp(t, async () => {
    throw new ModelUnavailableError("模型暂时无法处理这条消息。");
  });
  const created = await request("POST", "/api/tasks", { title: "买牛奶" });
  const chat = await request("POST", "/api/chat", {
    messages: [{ role: "user", content: "买牛奶这条删掉" }],
  });
  assert.deepEqual(chat, { status: 503, body: { error: "模型暂时无法处理这条消息。" } });
  assert.deepEqual(await request("GET", "/api/tasks"), { status: 200, body: [created.body] });
});

test("任务 API 可以用实际日期建任务、改期和清除截止日期", async (t) => {
  const { request } = await startTestApp(t);
  assert.equal(
    (await request("POST", "/api/tasks", { title: "寄样品", dueDate: "2026-02-30" })).status,
    400,
  );
  const created = await request("POST", "/api/tasks", { title: "寄样品", dueDate: "2026-12-01" });
  assert.equal(created.status, 201);
  const path = "/api/tasks/" + created.body.id;
  const changed = await request("PATCH", path, { dueDate: "2026-12-03" });
  assert.equal(changed.body.dueDate, "2026-12-03");
  const cleared = await request("PATCH", path, { dueDate: null });
  assert.deepEqual(cleared.body, { id: created.body.id, title: "寄样品", done: false });
});
