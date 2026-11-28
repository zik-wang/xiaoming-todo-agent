import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createJsonTaskStore } from "./task-store.ts";
import {
  conflictPrompt,
  finishReview,
  updateConflict,
  attachmentReply,
} from "./attachment-plans.ts";
import { recognizeAttachment } from "./attachment-input.ts";

const now = new Date(2026, 10, 28, 12);
test("从附件提取的任务先给草稿，偏好和同刻冲突在写入前核对", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "attachment-review-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createJsonTaskStore(join(dir, "tasks.json"));
  const [child] = store.createMany([
    { title: "接孩子放学", dueDate: "2026-11-29", eventTime: "17:00" },
  ]);
  const source = "明天下午五点取旗袍。";
  const plan = Object.assign(async () => ({}), {
    respond: async () =>
      JSON.stringify({
        items: [
          {
            title: "取旗袍",
            source: 0,
            quote: "五点取旗袍",
            dueDate: "tomorrow",
            eventTime: "17:00",
          },
        ],
      }),
  });
  const draft = await attachmentReply(
    [{ name: "通知", sections: [{ source: "第一页", text: source }], warnings: [] }],
    "提取待办",
    plan,
    now,
    [],
  );
  assert.deepEqual(store.list(), [child]);
  const conflict = finishReview(draft, "确认加入清单", store, now, [])!;
  assert.match(conflict, /时间冲突/);
  assert.deepEqual(store.list(), [child]);
  assert.match(finishReview(conflict, "新事项改到18:10", store, now, [])!, /已添加/);
  const [a, b] = store.list();
  assert.deepEqual(a, child);
  assert.equal(b.eventTime, "18:10");
  assert.equal(b.title, "取旗袍");
  assert.notEqual(b.id, child.id);
  assert.equal(
    conflictPrompt(
      store,
      [{ title: "喝水", dayPart: "下午", periodEstimated: true, dueDate: "tomorrow" }],
      now,
    ),
    undefined,
  );
  const change = updateConflict(store, { id: b.id, eventTime: "17:00" }, now)!;
  assert.match(change, /时间冲突/);
  finishReview(change, "两件都保留", store, now, []);
  assert.deepEqual(store.list(), [child, { ...b, eventTime: "17:00" }]);
});
test("资料引用必须出现在识别正文中，无效图片给出明确错误", async (t) => {
  const plan = Object.assign(async () => ({}), {
    respond: async () => '{"items":[{"title":"购买车票","source":0,"quote":"伪造原文"}]}',
  });
  await assert.rejects(
    attachmentReply(
      [{ name: "test", sections: [{ source: "表一", text: "发出请柬" }], warnings: [] }],
      "提取待办",
      plan,
      now,
      [],
    ),
    /核对/,
  );
  const dir = await mkdtemp(join(tmpdir(), "attachment-invalid-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await assert.rejects(
    recognizeAttachment("通知.png", Buffer.from("this is not an image"), dir),
    /图片格式/,
  );
});
