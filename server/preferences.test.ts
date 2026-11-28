import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { recordingPreferences } from "./preferences.ts";
import { createAgent } from "./agent.ts";
import { createJsonTaskStore } from "./task-store.ts";
import type { ChatMessage } from "../shared/chat.ts";

test("撤回只命中创建回执，记录偏好跨轮次和服务实例，独立工作区可恢复", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "preferences-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(dir, "tasks.json"));
  const old = tasks.create("上厕所", "2026-11-25");
  const file = join(dir, "recording-preferences.json");
  const prefs = recordingPreferences(file);
  const messages: ChatMessage[] = [];
  const agent = createAgent(
    tasks,
    async () => ({ action: "create", title: "上厕所", another: true }),
    undefined,
    prefs,
  );
  async function say(input: string) {
    messages.push({ role: "user", content: input });
    const reply = await agent(messages);
    messages.push({ role: "assistant", content: reply });
    return reply;
  }
  assert.match(await say("再单独加一条上厕所"), /已添加/);
  assert.match(await say("这你也记录？"), /记下了/);
  assert.match(await say("取消掉，这种小事以后不准记录"), /已撤掉/);
  assert.deepEqual(tasks.list(), [old]);
  for (let i = 0; i < 55; i++) await say("你好");
  for (const input of ["我需要小便", "我需要拉屎", "我准备下午拉屎"])
    assert.match(await say(input), /不记入/);
  assert.match(await say("我之前不是说了不要记录这种内容吗"), /如厕/);
  const reopened = recordingPreferences(file);
  assert.deepEqual(reopened.list(), ["如厕"]);
  const fresh = createAgent(
    tasks,
    async () => ({
      action: "create_many",
      items: [{ title: "上厕所" }, { title: "维修厕所水管" }],
    }),
    undefined,
    reopened,
  );
  const ask = (content: string) => fresh([{ role: "user", content }]);
  assert.match(await ask("帮我记两条，上厕所和维修厕所水管"), /维修厕所水管/);
  assert.deepEqual(
    tasks.list().map((t) => t.title),
    ["上厕所", "维修厕所水管"],
  );
  assert.match(await ask("以后可以记录如厕"), /恢复/);
  assert.deepEqual(prefs.list(), []);
  assert.match(await ask("以后不要记录喝奶茶"), /喝奶茶/);
  assert.match(await ask("我明天要喝奶茶"), /不记入/);
  assert.deepEqual(recordingPreferences(join(dir, "other.json")).list(), []);
});

test("旧窗口带回的禁记偏好可恢复，旧删除不重放", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "preferences-legacy-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(dir, "tasks.json"));
  const original = tasks.create("拉屎");
  const prefs = recordingPreferences(join(dir, "prefs.json"));
  const reply = createAgent(
    tasks,
    async () => {
      throw new Error("unexpected model call");
    },
    undefined,
    prefs,
  );
  const result = await reply([
    { role: "user", content: "我需要上厕所" },
    { role: "assistant", content: "已添加「上厕所」。" },
    { role: "user", content: "这你也记录？" },
    { role: "assistant", content: "我可以记多条待办。" },
    { role: "user", content: "取消掉，这种小事以后不准记录" },
    { role: "assistant", content: "已删除「上厕所」。" },
    { role: "user", content: "我准备下午拉屎" },
  ]);
  assert.match(result, /不记入/);
  assert.deepEqual(tasks.list(), [original]);
  assert.deepEqual(prefs.list(), ["如厕"]);
});

test("询问能力和起草方案只读，确认草案后才保存所有选定类别", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "routing-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(dir, "tasks.json"));
  const prefs = recordingPreferences();
  const messages: ChatMessage[] = [];
  const draft = "可以按事情的用途分两类：日常解闷、通勤闲聊。";
  const plans = [
    { action: "set_preferences", topics: ["错误类别"], blocked: true },
    { action: "capabilities" },
    { action: "discuss", message: draft },
    { action: "set_preferences", topics: ["日常解闷", "通勤闲聊"], blocked: true },
  ];
  const reply = createAgent(tasks, async () => plans.shift(), undefined, prefs);
  async function say(content: string) {
    messages.push({ role: "user", content });
    const answer = await reply(messages);
    messages.push({ role: "assistant", content: answer });
    return answer;
  }
  assert.match(await say("我能够额外标注有哪些内容你不准计入待办吗"), /自定义/);
  assert.equal(await say("帮我设计两类过滤规则，先别保存"), draft);
  assert.deepEqual(prefs.list(), []);
  assert.match(await say("这两类都采用，现在设置"), /通勤闲聊/);
  assert.deepEqual(prefs.list(), ["日常解闷", "通勤闲聊"]);
  assert.deepEqual(tasks.list(), []);
});

test("能力总览和开放创作走无工具对话，保留历史与当前任务状态", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "conversation-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(dir, "tasks.json"));
  const original = tasks.create("买牛奶");
  const prefs = recordingPreferences();
  const requests: string[] = [];
  const commands = [{ action: "capabilities" }, { action: "discuss" }, { action: "discuss" }];
  const planner = Object.assign(async () => commands.shift(), {
    respond: async (messages: { role: string; content: string }[]) => {
      assert.equal(messages[0].role, "system");
      assert.match(messages[0].content, /todo_create_many/);
      assert.match(messages[0].content, /todo_set_preferences/);
      if (requests.length === 2) assert.equal(messages.at(-2)?.content, "尺子说我有分寸。");
      requests.push(messages.at(-1)!.content);
      return ["可以写作和管理日程。", "尺子说我有分寸。", "我有分寸，偏偏量不出星期一。"][
        requests.length - 1
      ];
    },
  });
  const agent = createAgent(tasks, planner, undefined, prefs);
  const history: ChatMessage[] = [];
  for (const content of [
    "list一下你的能力",
    "参考「以后不要记录校对」这句台词，给尺子一句自我介绍",
    "改得更好笑",
  ]) {
    history.push({ role: "user", content });
    history.push({ role: "assistant", content: await agent(history) });
  }
  assert.equal(requests.length, 3);
  assert.match(history.at(-1)!.content, /星期一/);
  assert.deepEqual(tasks.list(), [original]);
  assert.deepEqual(prefs.list(), []);
});

test("分组和独立事项一次写入，撤回步骤保留其余 ID", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "mixed-goals-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(directory, "tasks.json"));
  const plans = [
    {
      action: "add_subtasks",
      groupTitle: "搬家",
      items: [{ title: "找纸箱" }, { title: "约车" }],
      standalone: [{ title: "取大衣" }],
    },
    { action: "delete", number: 3 },
  ];
  const agent = createAgent(tasks, async () => plans.shift());
  await agent([{ role: "user", content: "搬家要找纸箱和约车，再单独记取大衣。" }]);
  const before = tasks.list();
  assert.equal(before.length, 4);
  assert.equal(before[1].parentId, before[0].id);
  assert.equal(before[2].parentId, before[0].id);
  assert.equal(before[3].parentId, undefined);
  await agent([{ role: "user", content: "约车不用了，删掉。" }]);
  assert.deepEqual(tasks.list(), [before[0], before[1], before[3]]);
});
