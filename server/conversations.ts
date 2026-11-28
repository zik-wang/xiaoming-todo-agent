import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Conversation } from "../shared/conversation.ts";
import type { ChatMessage } from "../shared/chat.ts";
import type { TraceEvent } from "../shared/trace.ts";

const active = new Set<string>();
export const conversationId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function conversations(workspace: string) {
  const directory = join(workspace, "conversations");
  const file = (id: string) => join(directory, id + ".json");
  function load(id: string): Conversation | undefined {
    if (!conversationId.test(id) || !existsSync(file(id))) return;
    const chat: Conversation = JSON.parse(readFileSync(file(id), "utf8"));
    if (chat.pending && !active.has(file(id))) {
      chat.pending = false;
      chat.messages.push({ role: "assistant", content: "上次回复中断了，请先核对任务清单。" });
    }
    return chat;
  }
  function save(chat: Conversation) {
    mkdirSync(directory, { recursive: true });
    const staging = file(chat.id) + "." + randomUUID() + ".tmp";
    writeFileSync(staging, JSON.stringify(chat));
    renameSync(staging, file(chat.id));
  }
  return {
    load,
    list() {
      if (!existsSync(directory)) return [];
      return readdirSync(directory)
        .filter((name) => name.endsWith(".json") && conversationId.test(name.slice(0, -5)))
        .map((name) => {
          const { id, title, updatedAt } = load(name.slice(0, -5))!;
          return { id, title, updatedAt };
        })
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    begin(id: string, revision: number, user: ChatMessage) {
      const now = new Date().toISOString();
      const chat =
        load(id) ??
        ({
          id,
          title: user.content.slice(0, 50),
          updatedAt: now,
          messages: [],
          traces: {},
          pending: false,
        } as Conversation);
      if (chat.pending || chat.messages.length !== revision) return;
      chat.messages.push(user);
      chat.updatedAt = now;
      chat.pending = true;
      save(chat);
      active.add(file(id));
      return {
        messages: chat.messages.slice(),
        finish(reply: string, events: TraceEvent[]) {
          try {
            chat.traces[chat.messages.length] = events;
            chat.messages.push({ role: "assistant", content: reply });
            chat.updatedAt = new Date().toISOString();
            chat.pending = false;
            save(chat);
          } finally {
            active.delete(file(id));
          }
        },
      };
    },
  };
}
