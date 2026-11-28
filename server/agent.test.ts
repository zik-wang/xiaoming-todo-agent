import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ChatMessage } from "../shared/chat.ts";
import { createAgent } from "./agent.ts";
import { officialCase } from "./eval-cases.ts";
import { bindPeriods, requestedShift } from "./task-time.ts";
import { readShiftQuestion } from "../shared/shift-question.ts";
import { remainingTime, taskTimeLabel } from "../shared/task-time.ts";

test("随手记跨午夜仍有固定预计时间，重开与倒计时使用同一时刻", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "task-countdown-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "tasks.json"),
    store = createJsonTaskStore(path);
  const clock = new Date(2026, 10, 28, 23, 42);
  const agent = createAgent(
    store,
    async () => ({ action: "create", title: "买牛奶" }),
    () => clock,
  );
  const reply = await agent([{ role: "user", content: "帮我加一个买牛奶" }]);
  assert.match(reply, /2026-11-29 00:42.*系统估算.*还有1小时/);
  const [saved] = createJsonTaskStore(path).list();
  assert.equal(saved.timeRecordedAt, "2026-11-28T23:42");
  assert.equal(saved.dueDate, undefined);
  assert.equal(saved.remindAt, undefined);
  assert.equal(remainingTime(saved, new Date(2026, 10, 29, 0, 12).getTime()), "还有30分钟");
  assert.equal(remainingTime(saved, new Date(2026, 10, 29, 0, 44).getTime()), "已过2分钟");
  assert.equal(remainingTime({ dayPart: "下午", periodEstimated: true }, clock.getTime()), "");
  assert.match(taskTimeLabel({ dayPart: "下午", periodEstimated: true }), /原记录未保存钟点/);
  store.update(saved.id, { dueDate: "2026-12-01", eventTime: "09:30" });
  assert.equal(taskTimeLabel(store.list()[0]), "09:30");
});
import { createJsonTaskStore } from "./task-store.ts";

test("组合时长整段换算，提前和顺延都保留分钟", () => {
  for (const [request, expected] of [
    ["往后挪一个小时二十分钟", 80],
    ["向后推2小时零5分", 125],
    ["提前一个半小时又一刻钟", -105],
    ["延后半小时加上十分钟", 40],
  ] as const)
    assert.equal(requestedShift(request), expected, request);
  const items: Parameters<typeof bindPeriods>[0] = [{ title: "去车库" }];
  bindPeriods(items, "一个小时二十分钟后去车库", new Date(2026, 10, 30, 23, 30));
  assert.equal(items[0].dueDate, "2026-12-01");
  assert.equal(items[0].eventTime, "00:50");
});

test("补报原定钟点时绑定原 ID、日期和时长，并拒绝使用已经失效的问题", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "shift-choice-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createJsonTaskStore(join(dir, "tasks.json"));
  const [target, guard] = store.createMany([
    { title: "去南门取花盆", dueDate: "2026-11-29", dayPart: "下午" },
    { title: "洗门帘", dueDate: "2026-11-29", eventTime: "18:00" },
  ]);
  const agent = createAgent(
    store,
    async () => ({ action: "help" }),
    () => new Date(2026, 10, 28, 15),
  );
  const request: ChatMessage = { role: "user", content: "取花盆推迟两小时" };
  const question = await agent([request]);
  assert.deepEqual(readShiftQuestion(question)?.choices, ["14:00", "15:00", "16:00"]);
  assert.deepEqual(store.list(), [target, guard]);
  const answer = (text: string) =>
    agent([request, { role: "assistant", content: question }, { role: "user", content: text }]);
  assert.match(await answer("算了"), /取消/);
  assert.deepEqual(store.list(), [target, guard]);
  assert.match(await answer("两点"), /14:00 加 2小时 = 2026-11-29 16:00/);
  const saved = store.list();
  assert.equal(saved[0].id, target.id);
  assert.equal(saved[0].eventTime, "16:00");
  assert.deepEqual(saved[1], guard);
  assert.match(await answer("15:00"), /发生变化/);
  assert.deepEqual(store.list(), saved);
});

test("时段按改期请求的时刻推迟五小时，跨轮追问核对同一 ID 与实时倒计时", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "shift-explanation-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createJsonTaskStore(join(dir, "tasks.json"));
  let clock = new Date(2026, 10, 28, 15),
    calls = 0;
  const agent = createAgent(
    store,
    async () =>
      ++calls === 1
        ? { action: "create", title: "领演出票", dueDate: "today", dayPart: "下午" }
        : { action: "update", number: 1, reference: "recent", dayPart: "晚上" },
    () => clock,
  );
  const history: ChatMessage[] = [];
  async function say(content: string) {
    history.push({ role: "user", content });
    const answer = await agent(history);
    history.push({ role: "assistant", content: answer });
    return answer;
  }
  await say("我预期下午领演出票");
  const original = store.list()[0];
  assert.match(await say("下午不行了，推迟五个小时吧"), /15:00 加 5小时 = 2026-11-28 20:00/);
  const saved = store.list()[0];
  assert.equal(saved.id, original.id);
  assert.equal(saved.eventTime, "20:00");
  assert.equal(remainingTime(saved, clock.getTime()), "还有5小时");
  clock = new Date(2026, 10, 28, 16, 30);
  for (const message of [
    "我推迟五个小时为什么还有一个半小时就到了？",
    "对的",
    "那么请问，我三点输入的推迟五小时，为什么你理解成晚上之后就还有一个半小时？",
  ]) {
    const answer = await say(message);
    if (message === "对的") assert.match(answer, /领演出票.*目前排在 2026-11-28 20:00/);
    else assert.match(answer, /15:00 加 5小时.*20:00.*还有3小时30分钟/);
  }
  assert.equal(calls, 2);
  assert.deepEqual(store.list(), [saved]);
  // Replay a receipt from the old version that stored only the evening period.
  store.update(saved.id, { dayPart: "晚上" });
  const old = store.list();
  history.splice(4);
  history[3].content = history[3].content
    .replace(/（20:00）/u, "（晚上）")
    .replace(/计算依据：.*?。 /u, " ");
  assert.match(await say("为什么现在只剩一个半小时？"), /18:00.*距晚上还有1小时30分钟/);
  await say("对的");
  assert.match(
    await say("我三点输入的推迟五小时，为什么只剩这么短？"),
    /15:00 起算，应是 2026-11-28 20:00/,
  );
  assert.deepEqual(store.list(), old);
});

test("中文相对时间按各自分句计算，分别保留跨日钟点与明确日期", () => {
  const items: Parameters<typeof bindPeriods>[0] = [
    { title: "取蛋糕" },
    { title: "取雨靴" },
    { title: "还书", dueDate: "tomorrow", eventTime: "09:00" },
  ];
  bindPeriods(
    items,
    "半小时后去取蛋糕，四十五分钟后取雨靴，明早九点还书",
    new Date(2026, 10, 28, 23, 25),
  );
  assert.deepEqual(
    items.map((t) => [t.dueDate, t.eventTime]),
    [
      ["2026-11-28", "23:55"],
      ["2026-11-29", "00:10"],
      ["tomorrow", "09:00"],
    ],
  );
});

test("用另一种说法承接时间草案时，只完成草案提及的那一组", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "batch-draft-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createJsonTaskStore(join(dir, "tasks.json"));
  const [a, b, c] = store.createMany([
    { title: "取色卡" },
    { title: "核对染料" },
    { title: "寄请柬" },
  ]);
  const agent = createAgent(store, async (m) =>
    m.at(-1)?.content === "看清单" ? { action: "list" } : { action: "complete_shown" },
  );
  const initial: ChatMessage = { role: "user", content: "看清单" };
  const listing = await agent([initial]);
  const reply = await agent([
    initial,
    { role: "assistant", content: listing },
    { role: "user", content: "前两件几点做合适？" },
    { role: "assistant", content: "时刻草案\n1. 取色卡 14:00\n2. 核对染料 16:00" },
    { role: "user", content: "刚聊的那几件全收工啦" },
  ]);
  assert.match(reply, /已完成这批 2 条/);
  assert.deepEqual(store.list(), [{ ...a, done: true }, { ...b, done: true }, c]);
});

test("问候后一次建四条，保留时段；询问小时再批量报完工只影响最近那批", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "schedule-batch-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createJsonTaskStore(join(dir, "tasks.json"));
  const other = store.create("另一次上课");
  let calls = 0;
  const agent = createAgent(
    store,
    async () => {
      calls++;
      return {
        action: "create_many",
        items: ["上课", "买牛奶", "去小学接妹妹放学", "吃烧烤"].map((title) => ({ title })),
      };
    },
    () => new Date(2026, 10, 28, 10),
  );
  const history: ChatMessage[] = [];
  async function say(content: string) {
    history.push({ role: "user", content });
    const reply = await agent(history);
    history.push({ role: "assistant", content: reply });
    return reply;
  }
  await say("你好");
  await say("你记录一下，我今天下午要上课，买牛奶，然后去小学接我妹放学。晚上去吃烧烤");
  const batch = store.list().slice(1);
  assert.deepEqual(
    batch.map((t) => [t.dayPart, t.dueDate, t.eventTime]),
    ["下午", "下午", "下午", "晚上"].map((p) => [p, "2026-11-28", undefined]),
  );
  assert.match(await say("我时间呢？"), /吃烧烤（晚上）/);
  assert.match(await say("具体到小时啊"), /还缺具体钟点/);
  assert.match(await say("好了这些都做完了"), /已完成这批 4 条/);
  assert.deepEqual(store.list(), [other, ...batch.map((t) => ({ ...t, done: true }))]);
  assert.equal(calls, 1);
});

test("推算随本地系统时钟变化，显式时段和具体时刻优先", () => {
  for (const [hour, expected] of [
    [9, "上午"],
    [16, "下午"],
    [20, "晚上"],
  ] as const) {
    const items: Parameters<typeof bindPeriods>[0] = [
      { title: "取门票" },
      { title: "核价" },
      { title: "开场", eventTime: "19:15" },
    ];
    bindPeriods(items, "取门票，明早核价，晚上19:15开场", new Date(2026, 10, 28, hour));
    assert.deepEqual(
      items.map((t) => [t.dayPart, t.periodEstimated, t.eventTime]),
      [
        [expected, true, undefined],
        ["上午", undefined, undefined],
        [undefined, undefined, "19:15"],
      ],
    );
  }
});

test("清理过期预览按稳定 ID 整批删除，保留同名已完成项、顺延期和后来新增项", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cleanup-preview-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createJsonTaskStore(join(dir, "tasks.json"));
  const [undated, completed, first, second, meeting, today, last, grace] = store.createMany([
    { title: "买牛奶" },
    { title: "拉屎", dueDate: "2026-11-26" },
    { title: "拉屎", dueDate: "2026-11-26" },
    { title: "拉屎", dueDate: "2026-11-27" },
    { title: "开会", dueDate: "2026-11-27", eventTime: "09:00" },
    { title: "开会", dueDate: "2026-11-28" },
    { title: "拉屎", dueDate: "2026-11-26", spanDays: 1 },
    { title: "拉屎", dueDate: "2026-11-27", spanDays: 1 },
  ]);
  store.update(completed.id, { done: true });
  const reply = createAgent(
    store,
    async () => {
      throw Error("该路径不应要求模型重选目标");
    },
    () => new Date(2026, 10, 28, 12),
  );
  const start: ChatMessage = { role: "user", content: "你能把待办里面的过了时间的东西删掉吗" };
  const preview = await reply([start]);
  assert.deepEqual(
    [...preview.matchAll(/^(\d+)\. 待办/gm)].map((m) => Number(m[1])),
    [3, 4, 5, 7],
  );
  const later = store.create("拉屎", "2026-11-25");
  const confirm: ChatMessage = { role: "user", content: "这些都已经过期了，取消掉" };
  const history: ChatMessage[] = [start, { role: "assistant", content: preview }];
  const before = store.list();
  assert.match(await reply([...history, { role: "user", content: "先别删了" }]), /保留/);
  assert.deepEqual(store.list(), before);
  store.update(first.id, { dueDate: "2026-11-30" });
  const changed = store.list();
  assert.match(await reply([...history, confirm]), /变化/);
  assert.deepEqual(store.list(), changed);
  store.update(first.id, { dueDate: first.dueDate });
  assert.match(await reply([...history, confirm]), /删除.*4 条/);
  const survivors = [undated, completed, today, grace, later].map((t) => t.id);
  assert.deepEqual(
    store.list(),
    before.filter((t) => survivors.includes(t.id)),
  );
  for (const target of [first, second, meeting, last])
    assert.ok(!store.list().some((t) => t.id === target.id));
  assert.match(await reply([...history, confirm]), /变化/);
});

test("旧版逾期列表也能确认，超过六个同名目标一次写入", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cleanup-legacy-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createJsonTaskStore(join(dir, "tasks.json"));
  store.createMany(Array.from({ length: 8 }, () => ({ title: "交报表", dueDate: "2026-11-20" })));
  const kept = store.create("交报表", "2026-12-01");
  const reply = createAgent(
    store,
    async () => ({ action: "list", status: "pending", overdue: true }),
    () => new Date(2026, 10, 28),
  );
  const query: ChatMessage = { role: "user", content: "有哪些逾期待办？" };
  const list = await reply([query]);
  assert.match(list, /^1\. 待办/);
  assert.match(
    await reply([
      query,
      { role: "assistant", content: list },
      { role: "user", content: "把刚才列出的这些全部删了吧" },
    ]),
    /删除.*8 条/,
  );
  assert.deepEqual(store.list(), [kept]);
});

test("组合请求用简称指向两个待办时，即便模型给了编号也先澄清", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "todo-review-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const store = createJsonTaskStore(join(temporary, "tasks.json"));
  const before = store.createMany([{ title: "取公司的快递" }, { title: "取家里的快递" }]);
  const reply = createAgent(store, async () => ({
    action: "sequence",
    steps: [
      { action: "complete", number: 1 },
      { action: "create", title: "换电池" },
    ],
  }));
  assert.match(
    await reply([{ role: "user", content: "把快递标成完成，然后加一条换电池。" }]),
    /你指的是.*本轮清单未修改/,
  );
  assert.deepEqual(store.list(), before);
});

test("模型漏填会前提醒时，单场会议的明确时刻与提前量一起落盘", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "todo-review-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const store = createJsonTaskStore(join(temporary, "tasks.json"));
  const reply = createAgent(store, async () => ({
    action: "create",
    title: "项目例会",
    dueDate: "tomorrow",
  }));
  await reply([
    { role: "user", content: "明天上午九点开项目例会，帮我记下来。开会前半小时提醒我。" },
  ]);
  const [task] = store.list();
  assert.equal(task.eventTime, "09:00");
  assert.equal(task.leadMinutes, 30);
});

test("官方六轮通过真实存储执行，重开清单仍能查询", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "todo-agent-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const filename = join(temporary, "tasks.json");
  const tasks = createJsonTaskStore(filename);
  const actions = [
    () => ({ action: "create", title: "买牛奶" }),
    () => ({ action: "create", title: "取快递" }),
    () => ({ action: "list" }),
    () => ({ action: "complete", number: 1 }),
    () => ({ action: "delete", number: 2 }),
    () => ({ action: "list" }),
  ];
  const reply = createAgent(tasks, async () => actions.shift()?.());
  const messages: ChatMessage[] = [];
  for (const turn of officialCase.turns) {
    messages.push({ role: "user", content: turn.user });
    const answer = await reply(messages);
    for (const expected of turn.reply) assert.ok(answer.includes(expected));
    assert.deepEqual(
      tasks.list().map(({ title, done }) => [title, done]),
      turn.tasks,
    );
    messages.push({ role: "assistant", content: answer });
  }
  const restarted = createAgent(createJsonTaskStore(filename), async () => ({ action: "list" }));
  assert.match(
    await restarted([{ role: "user", content: "还有哪些任务？" }]),
    /^1\. 已完成 · 买牛奶（预计时间 \d{4}-\d{2}-\d{2} \d{2}:\d{2} · 系统估算） 〔[a-f0-9]{12}〕$/,
  );
});

test("追问后任务位置变化，序号仍指向上一次展示的对象", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "todo-agent-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(temporary, "tasks.json"));
  const first = tasks.create("寄旧手机");
  const second = tasks.create("寄新手机");
  const third = tasks.create("寄备用手机");
  const reply = createAgent(tasks, async (messages) =>
    messages.at(-1)?.content.includes("寄手机")
      ? { action: "clarify", numbers: [1, 2, 3] }
      : { action: "delete", number: 2, reference: "recent" },
  );
  const messages: ChatMessage[] = [{ role: "user", content: "把寄手机那条删掉" }];
  const question = await reply(messages);
  messages.push({ role: "assistant", content: question }, { role: "user", content: "第二项" });
  tasks.remove(first.id);
  assert.equal(await reply(messages), "已删除「寄新手机」。");
  assert.deepEqual(tasks.list(), [third]);

  assert.match(await reply(messages), /清单已变化/);
  assert.equal(
    tasks.list().some((task) => task.id === second.id),
    false,
  );
  assert.deepEqual(tasks.list(), [third]);
});

test("歧义追问期间不改动清单，选择后只完成对应任务", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "todo-agent-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(temporary, "tasks.json"));
  const company = tasks.create("取公司的快递");
  const home = tasks.create("取家里的快递");
  const reply = createAgent(tasks, async (messages) =>
    messages.at(-1)?.content === "家里的"
      ? { action: "complete", number: 2 }
      : { action: "clarify", numbers: [1, 2] },
  );
  const messages: ChatMessage[] = [{ role: "user", content: "快递拿了" }];
  const question = await reply(messages);
  assert.match(question, /取公司的快递.*取家里的快递/);
  assert.deepEqual(tasks.list(), [company, home]);
  messages.push({ role: "assistant", content: question }, { role: "user", content: "家里的" });
  assert.equal(await reply(messages), "已完成「取家里的快递」。");
  assert.deepEqual(tasks.list(), [company, { ...home, done: true }]);
});

test("拒绝无效动作、越界的任务编号和模型故障", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "todo-agent-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(temporary, "tasks.json"));
  const existing = tasks.create("交电费");
  const messages: ChatMessage[] = [{ role: "user", content: "删掉交电费" }];
  for (const badOutput of [undefined, { action: "delete" }, { action: "create", title: " " }]) {
    const reply = createAgent(tasks, async () => badOutput);
    assert.match(await reply(messages), /清单未修改/);
  }
  const invented = createAgent(tasks, async () => ({ action: "delete", number: 99 }));
  assert.match(await invented(messages), /找不到/);
  const unavailable = createAgent(tasks, async () => {
    throw new Error("test");
  });
  await assert.rejects(unavailable(messages), /模型暂时无法/);
  assert.deepEqual(tasks.list(), [existing]);
});

test("模型首次返回空内容时只重试解析，通过校验后写入一次", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "todo-agent-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(temporary, "tasks.json"));
  let calls = 0;
  const reply = createAgent(tasks, async () => {
    assert.deepEqual(tasks.list(), []);
    return ++calls === 1 ? undefined : { action: "create", title: "浇花" };
  });
  assert.match(
    await reply([{ role: "user", content: "帮我记一下浇花" }]),
    /^已添加「浇花」（预计时间 \d{4}-\d{2}-\d{2} \d{2}:\d{2} · 系统估算）（记录时还有1小时）。 〔[a-f0-9]{12}〕$/,
  );
  assert.equal(calls, 2);
  assert.equal(tasks.list().length, 1);
});

test("续接成功回执时按任务标识改期，同名旧任务不动", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "todo-agent-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(temporary, "tasks.json"));
  const old = tasks.create("取快递", "2026-11-25");
  const messages: ChatMessage[] = [{ role: "user", content: "我现在去取快递" }];
  let planCalls = 0;
  const reply = createAgent(
    tasks,
    async (input) => {
      ++planCalls;
      if (planCalls === 1) return { action: "create", title: "取快递", dueDate: "today" };
      assert.match(input[0].content, /最近一条单项成功回执对应当前清单 number=2/);
      return {
        action: "update",
        number: planCalls === 2 ? 1 : 2,
        reference: "recent",
        dueDate: "tomorrow",
      };
    },
    () => new Date(2026, 10, 26, 12),
  );
  messages.push(
    { role: "assistant", content: await reply(messages) },
    { role: "user", content: "那我明天再去取" },
  );
  const answer = await reply(messages);
  assert.match(answer, /已更新「取快递」（截止 2026-11-27）/);
  const stored = tasks.list();
  assert.deepEqual(stored[0], old);
  assert.equal(stored.length, 2);
  assert.equal(stored[1].dueDate, "2026-11-27");
  messages.push({ role: "assistant", content: answer }, { role: "user", content: "？" });
  assert.match(await reply(messages), /我刚才处理的是第 2 项.*2026-11-27/);
  assert.deepEqual(tasks.list(), stored);
  assert.equal(planCalls, 3);
});

test("候选相同就明说相同，解释后编号仍能回答原澄清", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "todo-agent-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(temporary, "tasks.json"));
  const original = tasks.createMany([{ title: "交材料" }, { title: "交材料" }]);
  const reply = createAgent(tasks, async (messages) => {
    switch (messages.at(-1)?.content) {
      case "这两项差在哪儿":
        return { action: "explain_context" };
      case "第二项":
        return { action: "complete", number: 1 };
      default:
        return { action: "clarify", numbers: [1, 2] };
    }
  });
  const messages: ChatMessage[] = [{ role: "user", content: "交材料的那项做完了" }];
  const prompt = await reply(messages);
  assert.match(prompt, /第 1 项.*无截止日期.*第 2 项.*无截止日期/);
  messages.push({ role: "assistant", content: prompt }, { role: "user", content: "？" });
  const explanation = await reply(messages);
  assert.match(explanation, /名称、状态和截止日期相同/);
  assert.doesNotMatch(explanation, /〔/);
  messages.push(
    { role: "assistant", content: explanation },
    { role: "user", content: "这两项差在哪儿" },
  );
  messages.push(
    { role: "assistant", content: await reply(messages) },
    { role: "user", content: "第二项" },
  );
  assert.deepEqual(tasks.list(), original);
  assert.equal(await reply(messages), "已完成「交材料」。");
  assert.deepEqual(tasks.list(), [original[0], { ...original[1], done: true }]);
});

test("假设和催答只能预演，明确确认后同时更新两条待办", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "todo-agent-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(temporary, "tasks.json"));
  const completed = tasks.create("交材料", "2026-11-25");
  tasks.update(completed.id, { done: true });
  tasks.create("交材料", "2026-11-26");
  tasks.create("交材料", "2026-11-27");
  const initial = tasks.list();
  const reply = createAgent(
    tasks,
    async () => ({
      action: "reschedule_group",
      title: "交材料",
      expectedCount: 2,
      dueDate: "day_after_tomorrow",
      mode: "apply",
    }),
    () => new Date(2026, 10, 26, 12),
  );
  const messages: ChatMessage[] = [{ role: "user", content: "我要是两份都留到后天呢？" }];
  const preview = await reply(messages);
  assert.match(preview, /第 2、3 项.*当前清单未修改/);
  assert.deepEqual(tasks.list(), initial);
  messages.push({ role: "assistant", content: preview }, { role: "user", content: "请回答我" });
  assert.equal(await reply(messages), preview);
  assert.deepEqual(tasks.list(), initial);
  messages.push(
    { role: "assistant", content: preview },
    { role: "user", content: "就把两条都改到后天" },
  );
  assert.match(await reply(messages), /已将第 2、3 项.*2026-11-28/);
  assert.deepEqual(tasks.list(), [
    initial[0],
    ...initial.slice(1).map((task) => ({ ...task, dueDate: "2026-11-28" })),
  ]);
});

test("普通同名新增先提示重复，单独新增需要明确说明", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "todo-agent-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(temporary, "tasks.json"));
  const existing = tasks.create("寄样品", "2026-11-26");
  const reply = createAgent(tasks, async () => ({
    action: "create",
    title: "寄样品",
    another: true,
  }));
  const messages: ChatMessage[] = [{ role: "user", content: "我要寄样品" }];
  const notice = await reply(messages);
  assert.match(notice, /已有待办「寄样品」/);
  assert.deepEqual(tasks.list(), [existing]);
  messages.push({ role: "assistant", content: notice }, { role: "user", content: "再单独加一条" });
  assert.match(await reply(messages), /已添加「寄样品」/);
  assert.equal(tasks.list().length, 2);
});

test("提到过去的一次同名活动时拒绝把它当作当前任务完成", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "todo-agent-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(temporary, "tasks.json"));
  const pending = tasks.create("开会", "2026-11-27");
  const reply = createAgent(tasks, async () => ({ action: "complete", number: 1 }));
  const answer = await reply([{ role: "user", content: "我昨天开了一个会" }]);
  assert.match(answer, /清单未修改/);
  assert.deepEqual(tasks.list(), [pending]);
});

test("混合安排把事件时刻和可能顺延日期写进清单并报告未执行的策略", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "todo-agent-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(temporary, "tasks.json"));
  const previous = tasks.create("旧单据", "2026-11-24");
  let calls = 0;
  const reply = createAgent(
    tasks,
    async () => {
      // 即使模型把过期策略错读成即时删除，执行器也不会调用删除工具。
      if (++calls === 1) return { action: "delete", number: 1 };
      return {
        action: "capture_tasks",
        items: [
          { title: "开会", time: "09:00", dueDate: "tomorrow" },
          { title: "开会", time: "15:00", dueDate: "day_after_tomorrow" },
          { title: "审单", dueDate: "today", alternateDate: "tomorrow" },
        ],
        limits: ["reminder", "expiry"],
        ambiguousReminderTime: true,
      };
    },
    () => new Date(2026, 10, 26, 12),
  );
  assert.match(await reply([{ role: "user", content: "你是谁？" }]), /我是小明/);
  const answer = await reply([
    { role: "user", content: "记录一下两场会议，再记审单，提醒我，日期过了就删除。" },
  ]);
  assert.match(answer, /已添加 3 条[\s\S]*过期自动清理[\s\S]*提醒时间待确认/);
  const stored = tasks.list();
  assert.deepEqual(stored[0], previous);
  assert.deepEqual(
    stored
      .slice(1)
      .map(({ title, dueDate, eventTime, spanDays, autoExpire }) => [
        title,
        dueDate,
        eventTime,
        spanDays,
        autoExpire,
      ]),
    [
      ["开会", "2026-11-27", "09:00", undefined, true],
      ["开会", "2026-11-28", "15:00", undefined, true],
      ["审单", "2026-11-26", undefined, 1, true],
    ],
  );
  assert.match(
    await reply([{ role: "user", content: "如果不能自动提醒，就不要记检查报告。" }]),
    /先不记录/,
  );
  assert.deepEqual(tasks.list(), stored);
  assert.equal(calls, 2);
});

test("一条批量创建指令中有非法日期时整批保持原样", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "todo-agent-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(temporary, "tasks.json"));
  const original = tasks.create("已经存在的任务");
  const reply = createAgent(tasks, async () => ({
    action: "create_many",
    items: [{ title: "寄样品" }, { title: "交报告", dueDate: "2026-02-30" }],
  }));
  assert.match(await reply([{ role: "user", content: "记两项待办" }]), /清单未修改/);
  assert.deepEqual(tasks.list(), [original]);
});

test("不再保留的事项移出清单；同名追问、找不到和要求保留时不改记录", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "todo-agent-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(temporary, "tasks.json"));
  const reply = createAgent(tasks, async () => ({ action: "complete", number: 1 }));
  const say = (content: string) => reply([{ role: "user", content }]);
  const kept = tasks.create("留存发票");
  tasks.create("订场地");
  assert.match(await say("订场地这条不需要再留在清单里了。"), /已删除/);
  assert.deepEqual(tasks.list(), [kept]);
  assert.match(await say("安排午餐不用留了。"), /找不到/);
  const other = tasks.create("留存发票");
  assert.match(await say("留存发票不用留在待办里了。"), /还是/);
  assert.match(await say("留存发票先别删。"), /保留/);
  assert.deepEqual(tasks.list(), [kept, other]);
});

test("口语报完工时，模型兜底或误选无关任务都应指出没有匹配项", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "todo-agent-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(temporary, "tasks.json"));
  const kept = tasks.create("交物业费");
  for (const plan of [{ action: "help" }, { action: "complete", number: 1 }]) {
    const reply = createAgent(tasks, async () => plan);
    assert.match(await reply([{ role: "user", content: "投影仪修好了。" }]), /找不到/);
    assert.deepEqual(tasks.list(), [kept]);
  }
});

test("有两个明确操作时拒绝仅包含第一步的计划", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "todo-agent-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(temporary, "tasks.json"));
  tasks.create("整理草稿");
  const reply = createAgent(tasks, async () => ({ action: "complete", number: 1 }));
  const result = await reply([
    { role: "user", content: "把整理草稿标为完成，然后添加核对主文档。" },
  ]);
  assert.match(result, /清单未修改/);
  assert.equal(tasks.list()[0].done, false);
});

test("组合计划的后续步骤失败时前一步也不落盘", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "todo-agent-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(temporary, "tasks.json"));
  const original = tasks.createMany([{ title: "检查设备" }, { title: "检查设备" }]);
  const reply = createAgent(tasks, async () => ({
    action: "sequence",
    steps: [
      { action: "create", title: "发回执" },
      { action: "complete", number: 1 },
    ],
  }));
  const result = await reply([{ role: "user", content: "添加发回执，然后把检查设备标为完成。" }]);
  assert.match(result, /第 2 步无法执行/);
  assert.match(result, /清单未修改/);
  assert.deepEqual(tasks.list(), original);
});

test("回答组合请求的澄清时仍需覆盖原有的全部操作", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "todo-agent-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const tasks = createJsonTaskStore(join(temporary, "tasks.json"));
  const original = tasks.createMany([{ title: "取公司的快递" }, { title: "取家里的快递" }]);
  const messages: ChatMessage[] = [{ role: "user", content: "把快递标成完成，然后加一条换电池。" }];
  const reply = createAgent(tasks, async (input) =>
    input.at(-1)?.content === "家里的"
      ? { action: "complete", number: 2 }
      : { action: "clarify", numbers: [1, 2] },
  );
  const clarification = await reply(messages);
  assert.match(clarification, /清单未修改/);
  messages.push({ role: "assistant", content: clarification }, { role: "user", content: "家里的" });
  assert.match(await reply(messages), /清单未修改/);
  assert.deepEqual(tasks.list(), original);
});

test("跨项目同名步骤用项目名澄清，保留项不能成为删除目标", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "venue-choice-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const keepFirst of [false, true]) {
    const store = createJsonTaskStore(join(dir, String(keepFirst) + ".json"));
    const parents = store.createMany([{ title: "排练" }, { title: "读书会" }]);
    const children = store.createMany(parents.map((p) => ({ title: "订场地", parentId: p.id })));
    const before = store.list();
    const plans = [
      { action: "delete", number: 3 },
      { action: "delete", number: 3 },
      { action: "delete", number: 4 },
    ];
    const agent = createAgent(store, async () => plans.shift());
    const messages: ChatMessage[] = [{ role: "user", content: "场地不用订了" }];
    const question = await agent(messages);
    assert.match(question, /排练/);
    assert.match(question, /读书会/);
    assert.deepEqual(store.list(), before);
    messages.push(
      { role: "assistant", content: question },
      {
        role: "user",
        content: keepFirst ? "排练保持不变，只取消读书会的" : "只取消读书会的，排练照旧",
      },
    );
    assert.match(await agent(messages), /已删除/);
    assert.equal(plans.length, 0);
    assert.deepEqual(
      store.list(),
      before.filter((t) => t.id !== children[1].id),
    );
  }
});
