import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Conversation, ConversationSummary } from "../shared/conversation.ts";
import type { ChatMessage } from "../shared/chat.ts";
import { requestReply, requestWorkspace, type WorkspaceSelection } from "./chat-client.ts";
import { ChatHistory, ProcessTrace } from "./ChatHistory.tsx";
import { TaskPanel } from "./TaskPanel.tsx";
import { useAttachments } from "./AttachmentInput.tsx";

function isSendShortcut(event: KeyboardEvent<HTMLTextAreaElement>) {
  // 中文输入法会用 Enter 确认选词，部分浏览器此时只报告键码 229。
  const composing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
  return event.key === "Enter" && !event.shiftKey && !composing;
}

const savedWorkspaceKey = "xiaoming-workspace-directory";

export default function App() {
  const [workspace, setWorkspace] = useState<WorkspaceSelection>();
  const [choosing, setChoosing] = useState(true);
  const [saved] = useState(() => sessionStorage.getItem(savedWorkspaceKey));
  const [directory, setDirectory] = useState(saved ?? "");
  const [opening, setOpening] = useState(saved !== null);
  const [workspaceError, setWorkspaceError] = useState("");

  useEffect(() => {
    if (saved === null) return;
    const controller = new AbortController();
    requestWorkspace(saved || null, controller.signal)
      .then((selection) => {
        if (controller.signal.aborted) return;
        setWorkspace(selection);
        setChoosing(false);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        sessionStorage.removeItem(savedWorkspaceKey);
        setWorkspaceError(error instanceof Error ? error.message : "无法恢复工作区。");
      })
      .finally(() => {
        if (!controller.signal.aborted) setOpening(false);
      });
    return () => controller.abort();
  }, [saved]);

  async function open(directory: string | null) {
    if (opening) return;
    setOpening(true);
    setWorkspaceError("");
    try {
      const selection = await requestWorkspace(directory);
      sessionStorage.setItem(savedWorkspaceKey, directory === null ? "" : selection.path);
      setWorkspace(selection);
      setChoosing(false);
    } catch (error) {
      setWorkspaceError(error instanceof Error ? error.message : "无法打开工作区。");
    } finally {
      setOpening(false);
    }
  }

  return (
    <div className="app">
      <header>
        <img src="/logo.png" alt="" />
        <strong>TokeNow</strong>
        <span>小明智能体</span>
        {workspace && !choosing && (
          <div className="workspace-toolbar">
            <span className="workspace-path" title={workspace.path}>
              {workspace.path}
            </span>
            <button
              type="button"
              onClick={() => {
                setDirectory(workspace.path);
                setWorkspaceError("");
                setChoosing(true);
              }}
            >
              切换工作区
            </button>
          </div>
        )}
      </header>
      {choosing && (
        <main className="workspace-setup">
          <div className="workspace-card">
            <h1>选择工作区</h1>
            <p>任务将保存在所选目录的 tasks.json。</p>
            <form
              className="workspace-form"
              aria-busy={opening}
              onSubmit={(event) => {
                event.preventDefault();
                if (directory.trim()) void open(directory.trim());
              }}
            >
              <label htmlFor="workspace-directory">本机目录路径</label>
              <input
                id="workspace-directory"
                type="text"
                value={directory}
                onChange={(event) => setDirectory(event.target.value)}
                placeholder={"如 E:\\小明数据\\评审演示"}
                disabled={opening}
                autoComplete="off"
                spellCheck={false}
                aria-describedby="workspace-hint"
              />
              <small id="workspace-hint">输入本机完整目录路径。目录不存在时会创建。</small>
              {workspaceError && (
                <p role="alert" className="error">
                  {workspaceError}
                </p>
              )}
              {opening && <p role="status">正在打开工作区…</p>}
              <div className="workspace-actions">
                <button className="open-workspace" disabled={opening || !directory.trim()}>
                  打开此工作区
                </button>
                <button type="button" disabled={opening} onClick={() => void open(null)}>
                  使用默认工作区
                </button>
                {workspace && (
                  <button type="button" disabled={opening} onClick={() => setChoosing(false)}>
                    取消
                  </button>
                )}
              </div>
            </form>
          </div>
        </main>
      )}
      {workspace && <ChatWorkspace key={workspace.path} workspace={workspace} hidden={choosing} />}
    </div>
  );
}

function ChatWorkspace({ workspace, hidden }: { workspace: WorkspaceSelection; hidden: boolean }) {
  const selectionKey = "xiaoming-conversation:" + workspace.path;
  const [selected, setSelected] = useState(
    () => sessionStorage.getItem(selectionKey) || crypto.randomUUID(),
  );
  const [list, setList] = useState<ConversationSummary[]>([]);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/conversations", {
        headers: { "X-Todo-Workspace": workspace.id },
      });
      if (!response.ok) throw Error();
      setList(await response.json());
      setError("");
    } catch {
      setError("会话列表加载失败。");
    }
  }, [workspace.id]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    sessionStorage.setItem(selectionKey, selected);
  }, [selected, selectionKey]);
  function choose(id: string) {
    setSelected(id);
    setExpanded(false);
  }
  const onSaved = useCallback(() => {
    void refresh();
    setRevision((n) => n + 1);
  }, [refresh]);
  const entries = list.some((chat) => chat.id === selected)
    ? list
    : [{ id: selected, title: "当前对话" }, ...list];
  return (
    <div className="workspace" hidden={hidden}>
      <nav className={"conversation-nav" + (expanded ? " expanded" : "")} aria-label="对话历史">
        <div className="conversation-actions">
          <strong>对话</strong>
          <button
            className="history-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            会话列表
          </button>
          <button onClick={() => choose(crypto.randomUUID())}>新对话</button>
        </div>
        {error && <button onClick={refresh}>{error} 重试</button>}
        <div className="conversation-list">
          {entries.map((chat) => (
            <button
              key={chat.id}
              title={chat.title}
              aria-current={chat.id === selected ? "page" : undefined}
              onClick={() => choose(chat.id)}
            >
              {chat.title}
            </button>
          ))}
        </div>
      </nav>
      <ConversationPane
        key={selected}
        workspaceId={workspace.id}
        conversationId={selected}
        onSaved={onSaved}
      />
      <TaskPanel revision={revision} workspaceId={workspace.id} />
    </div>
  );
}

function ConversationPane({
  workspaceId,
  conversationId,
  onSaved,
}: {
  workspaceId: string;
  conversationId: string;
  onSaved: () => void;
}) {
  const [traces, setTraces] = useState<Record<number, import("../shared/trace.ts").TraceEvent[]>>(
    {},
  );
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [reload, setReload] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const response = await fetch("/api/conversations/" + conversationId, {
          signal: controller.signal,
          headers: { "X-Todo-Workspace": workspaceId },
        });
        if (response.status === 404) {
          setLoading(false);
          return;
        }
        if (!response.ok) throw Error();
        const chat: Conversation = await response.json();
        if (controller.signal.aborted) return;
        setMessages(chat.messages);
        setTraces(chat.traces);
        setPending(chat.pending);
        setLoading(false);
        if (chat.pending) timer = setTimeout(load, 800);
        else onSaved();
      } catch {
        if (!controller.signal.aborted) {
          setLoadError(true);
          setLoading(false);
        }
      }
    }
    setLoading(true);
    setLoadError(false);
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [workspaceId, conversationId, onSaved, reload]);

  const attachments = useAttachments(workspaceId);
  async function send(text: string, includeFiles = false) {
    const files = includeFiles ? attachments.ready : [];
    if (includeFiles && attachments.reading) return;
    const content = text.trim() || (files.length ? "从附件提取待办，列给我确认。" : "");
    if (!content || pending || loading || loadError) return;
    const outgoing: ChatMessage[] = [
      ...messages,
      { role: "user", content, ...(files.length ? { attachments: files } : {}) },
    ];
    setMessages(outgoing);
    setDraft("");
    setPending(true);
    setTraces((old) => ({ ...old, [outgoing.length]: [] }));
    setError("");
    try {
      const answer = await requestReply(
        outgoing,
        workspaceId,
        (event) =>
          setTraces((old) => {
            const events = [...(old[outgoing.length] ?? [])];
            const last = events.at(-1);
            if (last?.type === "thinking" && event.type === "thinking")
              events[events.length - 1] = { type: "thinking", text: last.text + event.text };
            else events.push(event);
            return { ...old, [outgoing.length]: events };
          }),
        conversationId,
      );
      setMessages([...outgoing, { role: "assistant", content: answer }]);
      attachments.clear(files);
    } catch (cause) {
      setMessages(messages);
      setDraft(text);
      setError(cause instanceof Error ? `发送失败：${cause.message}` : "发送失败，请重试。");
      setReload((n) => n + 1);
    } finally {
      onSaved();
      setPending(false);
      requestAnimationFrame(() => input.current?.focus());
    }
  }

  return (
    <main>
      {loading ? (
        <p role="status">正在读取对话…</p>
      ) : loadError ? (
        <button onClick={() => setReload((n) => n + 1)}>对话读取失败，点击重试</button>
      ) : (
        <ChatHistory messages={messages} pending={pending} traces={traces} onSelectPrompt={send} />
      )}
      <div
        className="compose"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) e.preventDefault();
        }}
        onDrop={(e) => {
          if (e.dataTransfer.files.length) {
            e.preventDefault();
            void attachments.add(Array.from(e.dataTransfer.files));
          }
        }}
        onPaste={(e) => {
          const files = Array.from(e.clipboardData.files);
          if (files.length) {
            e.preventDefault();
            void attachments.add(files);
          }
        }}
      >
        {attachments.controls}
        {error && <ProcessTrace events={traces[messages.length + 1] ?? []} />}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void send(draft, true);
          }}
        >
          <textarea
            aria-label="消息"
            ref={input}
            placeholder="输入消息…"
            rows={2}
            value={draft}
            readOnly={pending || loading || loadError}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (isSendShortcut(event)) {
                event.preventDefault();
                void send(draft, true);
              }
            }}
          />
          <button
            className="send"
            disabled={
              pending ||
              loading ||
              loadError ||
              attachments.reading ||
              (!draft.trim() && !attachments.ready.length)
            }
            aria-label="发送消息"
          >
            ↑
          </button>
        </form>
        <small>Enter 发送 · Shift + Enter 换行</small>
      </div>
    </main>
  );
}
