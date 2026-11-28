export type TraceEvent =
  | { type: "phase"; label: string }
  | { type: "thinking"; text: string }
  | { type: "tool"; name: string; detail: string };
export type StreamFrame =
  | TraceEvent
  | { type: "answer"; reply: string }
  | { type: "error"; message: string };
