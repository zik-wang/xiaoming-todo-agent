import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJsonTaskStore } from "./task-store.ts";
import { tickSchedule } from "./scheduler.ts";
import { runTaskPlan } from "./task-harness.ts";
import { createAgent } from "./agent.ts";

test("改期、相对和固定提醒、跨日顺延、已完成保护和清理范围", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "schedule-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "tasks.json");
  const store = createJsonTaskStore(file);
  const [meeting, daily, done, plain, undated] = store.createMany([
    { title: "会议", dueDate: "2026-11-27", eventTime: "15:00", leadMinutes: 60, autoExpire: true },
    { title: "寄件", dueDate: "2026-11-27", remindAt: "09:00", spanDays: 1, autoExpire: true },
    { title: "完成项", dueDate: "2026-11-27", remindAt: "09:00", autoExpire: true },
    { title: "普通项", dueDate: "2026-11-27" },
    { title: "无日期", autoExpire: true },
  ]);
  store.update(done.id, { done: true });
  const tick = (day: number, hour: number, minute = 0) =>
    tickSchedule(store, new Date(2026, 10, day, hour, minute));
  const task = (id: string) => store.list().find((x) => x.id === id);
  tick(27, 9);
  assert.ok(task(daily.id)?.firedAt);
  assert.equal(task(done.id)?.firedAt, undefined);
  assert.equal(
    runTaskPlan(store, {
      steps: [{ tool: "update", arguments: { id: meeting.id, eventTime: "17:00" } }],
    }).status,
    "ok",
  );
  tick(27, 14);
  assert.equal(task(meeting.id)?.firedAt, undefined);
  tick(27, 16);
  assert.ok(task(meeting.id)?.firedAt);
  store.update(meeting.id, { dueDate: "2026-11-28" });
  tick(27, 17);
  assert.equal(task(meeting.id)?.firedAt, undefined);
  tick(28, 9);
  assert.equal(new Date(task(daily.id)!.firedAt!).getDate(), 28);
  tick(28, 16);
  const stamp = task(meeting.id)?.firedAt;
  assert.ok(stamp);
  tickSchedule(createJsonTaskStore(file), new Date(2026, 10, 28, 16, 1));
  assert.equal(task(meeting.id)?.firedAt, stamp);
  tick(29, 0);
  assert.deepEqual(
    store.list().map((x) => x.id),
    [done.id, plain.id, undated.id],
  );
});
test("刚记过的一批任务里，口语完成只匹配待办", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "recent-batch-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const s = createJsonTaskStore(join(dir, "tasks.json"));
  const old = s.create("取件");
  s.update(old.id, { done: true });
  const other = s.create("取件");
  const agent = createAgent(s, async () => ({
    action: "create_many",
    items: [{ title: "开会" }, { title: "取件", dueDate: "tomorrow" }],
  }));
  const messages = [{ role: "user" as const, content: "记一下开会和明天取件" }];
  const receipt = await agent(messages);
  assert.match(
    await agent([
      ...messages,
      { role: "assistant", content: receipt },
      { role: "user", content: "我取完了" },
    ]),
    /已完成/,
  );
  assert.equal(s.list().find((x) => x.id === other.id)?.done, false);
  assert.equal(s.list().at(-1)?.done, true);
});
