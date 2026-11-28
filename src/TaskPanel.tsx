import { useEffect, useState } from "react";
import { remainingTime, taskTimeLabel } from "../shared/task-time.ts";

interface Task {
  parentId?: string;
  priority?: string;
  effort?: string;
  id: string;
  title: string;
  done: boolean;
  dueDate?: string;
  eventTime?: string;
  dayPart?: string;
  periodEstimated?: boolean;
  timeRecordedAt?: string;
  remindAt?: string;
  leadMinutes?: number;
  spanDays?: number;
  autoExpire?: boolean;
  firedAt?: string;
}

interface TaskPanelProps {
  revision: number;
  workspaceId: string;
}

function isTask(value: unknown): value is Task {
  if (typeof value !== "object" || value === null) return false;
  return (
    "id" in value &&
    typeof value.id === "string" &&
    "title" in value &&
    typeof value.title === "string" &&
    "done" in value &&
    typeof value.done === "boolean" &&
    (!("dueDate" in value) || typeof value.dueDate === "string")
  );
}

export function TaskPanel({ revision, workspaceId }: TaskPanelProps) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [completing, setCompleting] = useState<Set<string>>(new Set());
  const [failed, setFailed] = useState<Set<string>>(new Set());
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  async function complete(task: Task) {
    if (completing.has(task.id)) return;
    setCompleting((ids) => new Set(ids).add(task.id));
    setFailed((ids) => {
      const next = new Set(ids);
      next.delete(task.id);
      return next;
    });
    try {
      const response = await fetch("/api/tasks/" + encodeURIComponent(task.id), {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "X-Todo-Workspace": workspaceId },
        body: JSON.stringify({ done: true }),
      });
      if (!response.ok) throw Error();
      setRefresh((v) => v + 1);
    } catch {
      setFailed((ids) => new Set(ids).add(task.id));
    } finally {
      setCompleting((ids) => {
        const next = new Set(ids);
        next.delete(task.id);
        return next;
      });
    }
  }
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/tasks", {
          headers: { "X-Todo-Workspace": workspaceId },
          signal: controller.signal,
          cache: "no-store",
        });
        if (!response.ok) throw new Error("任务清单读取失败");
        const result: unknown = await response.json();
        if (!Array.isArray(result) || !result.every(isTask)) throw new Error("任务清单格式错误");
        if (controller.signal.aborted) return;
        setTasks(result);
        setStatus("ready");
      } catch {
        if (!controller.signal.aborted) setStatus("error");
      }
    }
    void load();
    const timer = window.setInterval(load, 3000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [revision, refresh, workspaceId]);

  const [permission, setPermission] = useState(() =>
    typeof Notification === "undefined" ? "unavailable" : Notification.permission,
  );
  useEffect(() => {
    if (permission !== "granted") return;
    for (const task of tasks) {
      if (
        task.done ||
        !task.firedAt ||
        new Date(task.firedAt).toDateString() !== new Date().toDateString()
      )
        continue;
      const key = "todo-alarm:" + workspaceId + ":" + task.id;
      if (localStorage.getItem(key) === task.firedAt) continue;
      try {
        new Notification("小明提醒", { body: task.title, tag: key });
        localStorage.setItem(key, task.firedAt);
      } catch {
        /* The inline alert stays visible. */
      }
    }
  }, [tasks, permission, workspaceId]);
  const childrenByParent = new Map<string, Task[]>();
  const byId = new Map(tasks.map((t) => [t.id, t]));
  for (const task of tasks) {
    if (!task.parentId) {
      continue;
    }
    const children = childrenByParent.get(task.parentId) ?? [];
    children.push(task);
    childrenByParent.set(task.parentId, children);
  }
  function renderTask(task: Task): React.ReactElement {
    const children = childrenByParent.get(task.id) ?? [];
    const visibleChildren = children.filter((child) => child.done === task.done);
    const parent = task.parentId && byId.get(task.parentId);
    const relative = !task.done && remainingTime(task, now);
    const label = taskTimeLabel(task);
    const datedTime =
      !task.periodEstimated && label
        ? [task.dueDate ?? task.timeRecordedAt?.slice(0, 10), label].filter(Boolean).join(" ")
        : label;
    const actionLabel =
      "完成「" +
      task.title +
      "」" +
      (visibleChildren.some((child) => !child.done) ? "及其子任务" : "");
    return (
      <li key={task.id}>
        <div className="task-row-heading">
          <button
            type="button"
            className="complete-task"
            aria-label={task.done ? task.title + "已完成" : actionLabel}
            title={task.done ? "已完成" : actionLabel}
            disabled={task.done || completing.has(task.id)}
            onClick={() => void complete(task)}
          >
            <span aria-hidden="true">✓</span>
          </button>
          <div>
            {parent && parent.done !== task.done && (
              <small className="subtask-state">{parent.title} / </small>
            )}
            {task.title}
            {datedTime && <small className="task-due">{datedTime}</small>}
            {relative && (
              <small className="task-countdown" role="timer" aria-live="off">
                {relative}
              </small>
            )}
          </div>
        </div>
        {failed.has(task.id) && <small role="alert">完成状态未能确认，请刷新清单后重试。</small>}
        {children.length > 0 && (
          <small className="subtask-progress">
            已完成 {children.filter((item) => item.done).length}/{children.length}
          </small>
        )}
        {(task.priority || task.effort) && (
          <small className="task-due">
            {[task.priority && "优先级" + task.priority, task.effort && "工作量" + task.effort]
              .filter(Boolean)
              .join(" · ")}
          </small>
        )}
        {!task.done &&
          task.firedAt &&
          new Date(task.firedAt).toDateString() === new Date().toDateString() && (
            <strong role="alert">
              {" "}
              到时间了 ·{" "}
              {new Date(task.firedAt).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              })}
            </strong>
          )}
        {!task.done && (
          <small>
            {task.remindAt
              ? task.remindAt + " 提醒"
              : task.leadMinutes != null
                ? "提前 " + task.leadMinutes + " 分钟提醒"
                : ""}
            {task.spanDays ? " · 可顺延 " + task.spanDays + " 天" : ""}
            {task.autoExpire ? " · 过期自动清理" : ""}
          </small>
        )}
        {!task.done && (
          <ScheduleEditor
            key={[
              task.id,
              task.dueDate,
              task.eventTime,
              task.remindAt,
              task.leadMinutes,
              task.spanDays,
              task.autoExpire,
            ].join("|")}
            task={task}
            workspaceId={workspaceId}
            saved={() => setRefresh((v) => v + 1)}
          />
        )}
        {task.dueDate && <small className="task-due">截止 {task.dueDate}</small>}
        {visibleChildren.length > 0 && (
          <ul className="subtasks" aria-label={task.title + "的子任务"}>
            {visibleChildren.map(renderTask)}
          </ul>
        )}
      </li>
    );
  }
  const groups = [false, true].map((done) => {
    const members = tasks.filter((t) => t.done === done);
    return {
      title: done ? "已完成" : "待办",
      count: members.length,
      tasks: members.filter((t) => !t.parentId || byId.get(t.parentId)?.done !== done),
    };
  });
  return (
    <aside className="task-panel" aria-labelledby="tasks-label">
      <div className="task-panel-top">
        <h2 id="tasks-label">任务清单</h2>
        <button
          type="button"
          disabled={status === "loading"}
          onClick={() => setRefresh((value) => value + 1)}
        >
          刷新清单
        </button>
      </div>
      {permission === "default" && (
        <button onClick={async () => setPermission(await Notification.requestPermission())}>
          开启桌面提醒
        </button>
      )}
      <div className="task-content" aria-busy={status === "loading"} aria-live="polite">
        {status === "loading" && (
          <p className="task-note" role="status">
            正在读取清单…
          </p>
        )}
        {status === "error" && (
          <p className="error" role="alert">
            无法读取任务清单，请刷新重试。
          </p>
        )}
        {status === "ready" && tasks.length === 0 && (
          <p className="task-note">清单里还没有任务。</p>
        )}
        {status === "ready" &&
          groups
            .filter((group) => group.tasks.length > 0)
            .map((group) => (
              <section key={group.title} className="task-group" aria-label={group.title}>
                <h3>
                  {group.title} <span>{group.count}</span>
                </h3>
                <ul>{group.tasks.map(renderTask)}</ul>
              </section>
            ))}
      </div>
    </aside>
  );
}

function ScheduleEditor({
  task,
  workspaceId,
  saved,
}: {
  task: Task;
  workspaceId: string;
  saved: () => void;
}) {
  const [error, setError] = useState("");
  const [mode, setMode] = useState(
    task.remindAt ? "fixed" : task.leadMinutes != null ? "relative" : "off",
  );
  return (
    <details>
      <summary>编辑时间与提醒</summary>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const fields = new FormData(form);
          const body = {
            dueDate: fields.get("date"),
            eventTime: fields.get("event") || undefined,
            remindAt: mode === "fixed" ? fields.get("alarm") : null,
            leadMinutes: mode === "relative" ? Number(fields.get("minutes")) : null,
            spanDays: Number(fields.get("span")),
            autoExpire: fields.has("expire"),
          };
          try {
            const res = await fetch("/api/tasks/" + encodeURIComponent(task.id), {
              method: "PATCH",
              headers: { "Content-Type": "application/json", "X-Todo-Workspace": workspaceId },
              body: JSON.stringify(body),
            });
            if (!res.ok) throw Error();
            setError("");
            form.closest("details")?.removeAttribute("open");
            saved();
          } catch {
            setError("保存失败，请重试。");
          }
        }}
      >
        <label>
          截止日期 <input type="date" name="date" defaultValue={task.dueDate} required />
        </label>
        <label>
          活动时间{" "}
          <input
            type="time"
            name="event"
            defaultValue={task.eventTime}
            required={mode === "relative"}
          />
        </label>
        <label>
          提醒方式{" "}
          <select value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="off">关闭</option>
            <option value="fixed">固定时刻</option>
            <option value="relative">活动前</option>
          </select>
        </label>
        {mode === "fixed" && (
          <label>
            提醒时刻 <input type="time" name="alarm" defaultValue={task.remindAt} required />
          </label>
        )}
        {mode === "relative" && (
          <label>
            提前分钟数{" "}
            <input
              type="number"
              name="minutes"
              min="0"
              max="10080"
              defaultValue={task.leadMinutes ?? 30}
              required
            />
          </label>
        )}
        <label>
          可顺延天数{" "}
          <input
            type="number"
            name="span"
            min="0"
            max="31"
            defaultValue={task.spanDays ?? 0}
            required
          />
        </label>
        <label>
          <input type="checkbox" name="expire" defaultChecked={task.autoExpire} />
          最后一天结束后自动清理未完成项
        </label>
        <button>保存时间设置</button>
        {error && <span role="alert">{error}</span>}
      </form>
    </details>
  );
}
