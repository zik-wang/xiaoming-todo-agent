import type { ChatMessage } from "./chat.ts";
import type { TraceEvent } from "./trace.ts";

export interface ConversationSummary {
  id: string;
  title: string;
  updatedAt: string;
}
export interface Conversation extends ConversationSummary {
  messages: ChatMessage[];
  traces: Record<number, TraceEvent[]>;
  pending: boolean;
}
