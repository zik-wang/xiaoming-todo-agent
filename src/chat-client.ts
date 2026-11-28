import type { ChatMessage } from "../shared/chat.ts";
import type { TraceEvent, StreamFrame } from "../shared/trace.ts";

export interface WorkspaceSelection {
  id: string;
  path: string;
}

export async function requestWorkspace(
  directory: string | null,
  signal?: AbortSignal,
): Promise<WorkspaceSelection> {
  const response = await fetch("/api/workspace", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ directory }),
    signal,
  });
  const body = await response.json();
  if (response.ok && typeof body.id === "string" && typeof body.path === "string") return body;
  throw new Error(typeof body.error === "string" ? body.error : "工作区暂时无法打开。");
}

export async function requestReply(
  messages: ChatMessage[],
  workspaceId: string,
  onEvent?: (e: TraceEvent) => void,
  conversationId?: string,
): Promise<string> {
  const response = await fetch("/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Todo-Workspace": workspaceId,
      Accept: onEvent ? "application/x-ndjson" : "application/json",
      ...(conversationId
        ? { "X-Todo-Conversation": conversationId, "X-Todo-Revision": String(messages.length - 1) }
        : {}),
    },
    body: JSON.stringify({ messages: conversationId ? messages.slice(-1) : messages }),
  });
  if (
    response.ok &&
    response.headers.get("content-type")?.includes("application/x-ndjson") &&
    response.body
  ) {
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let end: number;
        while ((end = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 1);
          if (!line.trim()) continue;
          const frame = JSON.parse(line) as StreamFrame;
          if (frame.type === "answer") return frame.reply;
          if (frame.type === "error") throw new Error(frame.message);
          onEvent?.(frame);
        }
      }
    } finally {
      reader.releaseLock();
    }
    throw new Error("连接中断，请刷新清单核对结果。");
  }
  const body: unknown = await response.json();
  if (typeof body === "object" && body !== null) {
    if (response.ok && "reply" in body && typeof body.reply === "string") return body.reply;
    if ("error" in body && typeof body.error === "string") throw new Error(body.error);
  }
  throw new Error("服务暂时不可用。");
}
