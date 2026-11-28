import { Fragment, useEffect, useRef } from "react";
import type { TraceEvent } from "../shared/trace.ts";
import type { ChatMessage } from "../shared/chat.ts";
import { readShiftQuestion } from "../shared/shift-question.ts";
import {
  reviewKind,
  reviewText,
  conflictActions,
  importActions,
} from "../shared/review-actions.ts";

const examplePrompts = [
  "帮我记两件事，今天整理会议纪要，明天给供应商回邮件",
  "今天有哪些到期？",
  "看看我的待办",
];

function visibleMessage(message: ChatMessage) {
  if (message.role !== "assistant") return message.content;
  if (reviewKind(message.content)) return reviewText(message.content);
  if (readShiftQuestion(message.content)) return message.content.replace(/ 〔[a-f0-9]{12}〕$/u, "");
  return message.content
    .split("\n")
    .map((line) => {
      const isTaskDisplay =
        /^(?:第 \d+ 步 · )?(?:· |\d+\. (?:待办|已完成) · |(?:已添加|已更新|已有待办)「)|你指的是第 \d+ 项「/.test(
          line,
        );
      return isTaskDisplay ? line.replace(/[ ]?〔[a-f0-9]{12}(?::recent)?〕/g, "") : line;
    })
    .join("\n");
}

interface ChatHistoryProps {
  traces: Record<number, TraceEvent[]>;
  messages: ChatMessage[];
  pending: boolean;
  onSelectPrompt: (prompt: string) => void;
}

export function ProcessTrace({
  events,
  active = false,
}: {
  events: TraceEvent[];
  active?: boolean;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  const visible = events.length > 0;
  useEffect(() => {
    if (details.current) details.current.open = active;
  }, [active, visible]);
  if (!events.length) return null;
  return (
    <details ref={details} className="process-trace" aria-live="off">
      <summary>{active ? "正在处理" : "查看处理过程"}</summary>
      {events.map((e, i) =>
        e.type === "thinking" ? (
          <div key={i}>
            <small>模型思考</small>
            <div className="thinking-text">{e.text}</div>
          </div>
        ) : e.type === "phase" ? (
          <strong key={i}>{e.label}</strong>
        ) : (
          <div key={i}>
            <code>{e.name}</code>
            <div>{e.detail}</div>
          </div>
        ),
      )}
    </details>
  );
}
export function ChatHistory({ messages, pending, traces, onSelectPrompt }: ChatHistoryProps) {
  const viewport = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [messages, pending]);

  return (
    <div className="scroll" ref={viewport}>
      {messages.length === 0 ? (
        <section className="welcome">
          <img src="/logo.png" alt="" />
          <h1>小明智能体</h1>
          <p>今天有什么待办？</p>
          <div className="examples">
            {examplePrompts.map((prompt) => (
              <button key={prompt} onClick={() => onSelectPrompt(prompt)}>
                {prompt}
                <span aria-hidden="true">↗</span>
              </button>
            ))}
          </div>
        </section>
      ) : (
        <div className="thread" role="log" aria-label="对话记录" aria-live="polite">
          {messages.map((message, index) => (
            <Fragment key={index}>
              {message.role === "assistant" && <ProcessTrace events={traces[index] ?? []} />}
              <div className={`message ${message.role}`}>
                <small>{message.role === "user" ? "你" : "小明智能体"}</small>
                <div>{visibleMessage(message)}</div>
                {message.attachments?.map((f, i) => (
                  <details key={i} className="sent-attachment">
                    <summary>{f.name} · 识别文字</summary>
                    <pre>{f.sections.map((s) => s.source + "\n" + s.text).join("\n\n")}</pre>
                  </details>
                ))}
                {message.role === "assistant" && index === messages.length - 1 && !pending && (
                  <OriginalTimeChoices content={message.content} onSelect={onSelectPrompt} />
                )}
              </div>
            </Fragment>
          ))}
          {pending && (
            <>
              <ProcessTrace events={traces[messages.length] ?? []} active />
              <p role="status">正在回复…</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function OriginalTimeChoices({
  content,
  onSelect,
}: {
  content: string;
  onSelect: (time: string) => void;
}) {
  const question = readShiftQuestion(content);
  const kind = reviewKind(content);
  if (!question && !kind) return null;
  return (
    <div
      className="original-time-choices"
      role="group"
      aria-label={question ? "选择原定时间" : kind === "conflict" ? "处理时间冲突" : "确认附件待办"}
    >
      {(question?.choices ?? (kind === "conflict" ? conflictActions : importActions)).map(
        (time) => (
          <button key={time} type="button" onClick={() => onSelect(time)}>
            {time}
          </button>
        ),
      )}
    </div>
  );
}
