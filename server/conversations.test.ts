import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { conversations } from "./conversations.ts";

test("同一对话并发提交只接受一次，重新打开工作区后可还原消息和工具回执", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "conversation-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const a = conversations(dir),
    id = randomUUID(),
    user = { role: "user", content: "两点" } as const;
  const turn = a.begin(id, 0, user)!;
  assert.ok(turn);
  const reopened = conversations(dir);
  assert.equal(reopened.load(id)?.pending, true);
  assert.equal(reopened.begin(id, 0, user), undefined);
  turn.finish("已更新", [{ type: "tool", name: "todo_update", detail: "回读" }]);
  assert.equal(reopened.begin(id, 0, user), undefined);
  assert.deepEqual(reopened.load(id)?.messages, [user, { role: "assistant", content: "已更新" }]);
  assert.equal(reopened.load(id)?.traces[1][0].type, "tool");
  assert.equal(reopened.list()[0].id, id);
  assert.deepEqual(conversations(join(dir, "另一个工作区")).list(), []);
});
