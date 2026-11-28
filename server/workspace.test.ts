import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createAgent } from "./agent.ts";
import { createApp } from "./app.ts";
import { createJsonTaskStore } from "./task-store.ts";
import { openLocalWorkspace, openWorkspace } from "./workspace.ts";

async function workspaceTemp(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "todo-workspace-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test("工作区参数优先，支持中文和空格，切换目录后分别读取清单", async (t) => {
  const directory = await workspaceTemp(t);
  const workspaceA = join(directory, "面试演示 A");
  const workspaceB = join(directory, "面试演示 B");
  const env = { TODO_WORKSPACE: workspaceB, TODO_DATA_FILE: join(directory, "legacy.json") };
  const first = openWorkspace(workspaceA, env);
  assert.equal(first.taskFile, join(workspaceA, "tasks.json"));
  const task = createJsonTaskStore(first.taskFile).create("给阳台浇水");

  const second = openWorkspace(undefined, env);
  assert.equal(second.taskFile, join(workspaceB, "tasks.json"));
  assert.deepEqual(createJsonTaskStore(second.taskFile).list(), []);
  assert.deepEqual(createJsonTaskStore(openWorkspace(workspaceA, env).taskFile).list(), [task]);
});

test("兼容旧 JSON 路径配置，已有任务可以直接读取", async (t) => {
  const directory = await workspaceTemp(t);
  const taskFile = join(directory, "personal-tasks.json");
  const task = createJsonTaskStore(taskFile).create("买牛奶");
  const workspace = openWorkspace(undefined, { TODO_DATA_FILE: taskFile });
  assert.equal(workspace.path, directory);
  assert.equal(workspace.taskFile, taskFile);
  assert.deepEqual(createJsonTaskStore(workspace.taskFile).list(), [task]);
});

test("工作区参数为空或指向文件时给出错误", async (t) => {
  const directory = await workspaceTemp(t);
  const file = join(directory, "这是一个文件.txt");
  await writeFile(file, "workspace path test");
  assert.throws(() => openWorkspace("", {}), /非空目录路径/);
  assert.throws(() => openWorkspace(file, {}), /请指定一个可写目录/);
});

test("页面可打开工作区，聊天、任务 API 和默认清单互相隔离", async (t) => {
  const directory = await workspaceTemp(t);
  const defaults = openWorkspace(join(directory, "默认"), {});
  const tasks = createJsonTaskStore(defaults.taskFile);
  const replyFor = (store: typeof tasks) =>
    createAgent(store, async () => ({ action: "create", title: "买牛奶" }));
  const app = createApp({
    tasks,
    reply: replyFor(tasks),
    workspace: {
      path: defaults.path,
      open(path) {
        const opened = openLocalWorkspace(path);
        const store = createJsonTaskStore(opened.taskFile);
        return { path: opened.path, tasks: store, reply: replyFor(store) };
      },
    },
  });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server[Symbol.asyncDispose]());
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  function open(directory: string | null, originHeader = origin) {
    return fetch(origin + "/api/workspace", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: originHeader },
      body: JSON.stringify({ directory }),
    });
  }
  assert.equal((await open(join(directory, "跨站"), "https://example.test")).status, 403);
  assert.equal((await open("相对路径")).status, 400);
  assert.deepEqual(await (await open(null)).json(), { id: "default", path: defaults.path });
  const selection = await (await open(join(directory, "面试演示 A"))).json();
  const another = await (await open(join(directory, "面试演示 B"))).json();
  assert.notEqual(selection.id, another.id);
  assert.equal((await (await open(selection.path)).json()).id, selection.id);
  const chat = await fetch(origin + "/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Todo-Workspace": selection.id },
    body: JSON.stringify({ messages: [{ role: "user", content: "帮我记一下买牛奶" }] }),
  });
  assert.equal(chat.status, 200);
  assert.match((await chat.json()).reply, /已添加/);
  const read = (id: string) =>
    fetch(origin + "/api/tasks", { headers: { "X-Todo-Workspace": id } });
  assert.equal((await (await read(selection.id)).json())[0].title, "买牛奶");
  assert.deepEqual(await (await read(another.id)).json(), []);
  assert.deepEqual(await (await read("default")).json(), []);
  assert.equal((await read("stale")).status, 409);
  assert.deepEqual(await (await fetch(origin + "/api/tasks")).json(), []);
});
