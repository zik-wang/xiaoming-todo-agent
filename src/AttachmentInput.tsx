import { useRef, useState } from "react";
import type { Attachment } from "../shared/chat.ts";

const accept = ".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip,.jpg,.jpeg,.png,.txt,.csv";
type Entry = { id: string; file: File; result?: Attachment; error?: string };
export function useAttachments(workspaceId: string) {
  const [entries, setEntries] = useState<Entry[]>([]),
    [notice, setNotice] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  async function read(entry: Entry) {
    const patch = (fields: Partial<Entry>) =>
      setEntries((list) => list.map((t) => (t.id === entry.id ? { ...t, ...fields } : t)));
    patch({ error: undefined });
    try {
      if (entry.file.size > 12 * 1024 * 1024) throw Error("单个文件上限 12 MB");
      const res = await fetch("/api/attachments/read", {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Todo-Workspace": workspaceId,
          "X-File-Name": encodeURIComponent(entry.file.name),
        },
        body: entry.file,
      });
      const result = await res.json();
      if (!res.ok) throw Error(result.error ?? "识别失败");
      patch({ result });
    } catch (e) {
      patch({ error: e instanceof Error ? e.message : "识别失败" });
    }
  }
  async function add(files: File[]) {
    const selected = files
      .slice(0, Math.max(0, 4 - entries.length))
      .map((file) => ({ id: crypto.randomUUID(), file }));
    setNotice(selected.length < files.length ? "每条消息最多放 4 个附件。" : "");
    setEntries((list) => [...list, ...selected]);
    for (const entry of selected) await read(entry);
  }
  const ready = entries.flatMap((e) => (e.result ? [e.result] : []));
  return {
    add,
    ready,
    reading: entries.some((e) => !e.error && !e.result),
    clear: (sent: Attachment[]) => {
      setEntries((list) => list.filter((e) => !e.result || !sent.includes(e.result)));
      setNotice("");
    },
    controls: (
      <div className="attachment-input">
        <input
          type="file"
          hidden
          ref={picker}
          multiple
          accept={accept}
          aria-label="选择附件"
          onChange={(e) => {
            void add(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        <button type="button" onClick={() => picker.current?.click()}>
          添加附件
        </button>
        <small>{entries.length ? "发送识别文字给当前模型" : "也可拖入文件或粘贴截图"}</small>
        {notice && <small role="status">{notice}</small>}
        {entries.map((e) => (
          <div key={e.id} className="attachment-row">
            {e.result ? (
              <details>
                <summary>{e.file.name} · 已识别</summary>
                {e.result.warnings.map((w, i) => (
                  <p key={i}>{w}</p>
                ))}
                <pre>{e.result.sections.map((s) => s.source + "\n" + s.text).join("\n\n")}</pre>
              </details>
            ) : (
              <span>
                {e.file.name} · {e.error ?? "识别中…"}
              </span>
            )}
            {e.error && (
              <button type="button" onClick={() => void read(e)}>
                重试
              </button>
            )}
            <button
              type="button"
              aria-label={"移除 " + e.file.name}
              onClick={() => setEntries((list) => list.filter((t) => t.id !== e.id))}
            >
              移除
            </button>
          </div>
        ))}
      </div>
    ),
  };
}
