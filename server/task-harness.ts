import { randomUUID } from "node:crypto";
import { emitTrace } from "./trace.ts";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  planningFields,
  scheduleFields,
  dueDateSchema,
  type TaskAccess,
  type TaskStore,
} from "./task-store.ts";

export const titleSchema = z.string().trim().min(1).max(200);
const relativeDays = { today: 0, tomorrow: 1, day_after_tomorrow: 2 } as const;
export const dateRef = z.union([
  dueDateSchema,
  z.enum(["today", "tomorrow", "day_after_tomorrow"]),
]);
export const newTask = z.strictObject({
  ...planningFields,
  ...scheduleFields,
  title: titleSchema,
  dueDate: dateRef.optional(),
});
export const listFields = {
  status: z.enum(["all", "pending", "done"]).default("all"),
  dueDate: dateRef.optional(),
  overdue: z.boolean().optional(),
  order: z.enum(["due_asc", "due_desc"]).optional(),
};
export const updateFields = {
  ...planningFields,
  ...scheduleFields,
  title: titleSchema.optional(),
  dueDate: z.union([dateRef, z.literal("clear")]).optional(),
};
export const validUpdate = (fields: { title?: string; dueDate?: string }) =>
  fields.title !== undefined ||
  fields.dueDate !== undefined ||
  Object.keys({ ...scheduleFields, ...planningFields }).some((key) => key in fields);

export function localDate(now: Date, offset = 0) {
  const day = new Date(now);
  day.setDate(day.getDate() + offset);
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");
}
export function resolveDate(date: string, now: Date) {
  return Object.hasOwn(relativeDays, date)
    ? localDate(now, relativeDays[date as keyof typeof relativeDays])
    : date;
}

export function isOverdue(
  task: { dueDate?: string; done: boolean; spanDays?: number },
  today: string,
) {
  if (task.done || !task.dueDate) return false;
  const lastDay = task.spanDays
    ? localDate(new Date(task.dueDate + "T00:00:00"), task.spanDays)
    : task.dueDate;
  return lastDay < today;
}

type ActualTask = ReturnType<TaskAccess["list"]>[number];
interface TaskData {
  parentId?: string;
  priority?: string;
  effort?: string;
  id: string;
  title: string;
  done: boolean;
  dueDate?: string;
  number?: number;
  eventTime?: string;
  dayPart?: string;
  periodEstimated?: boolean;
  timeRecordedAt?: string;
  remindAt?: string | null;
  leadMinutes?: number | null;
  spanDays?: number;
  autoExpire?: boolean;
}
interface ToolData {
  tasks: TaskData[];
  changed: boolean;
  total?: number;
}
class ToolFailure extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function taskData(
  {
    id,
    title,
    done,
    dueDate,
    eventTime,
    dayPart,
    periodEstimated,
    timeRecordedAt,
    remindAt,
    leadMinutes,
    spanDays,
    autoExpire,
    parentId,
    priority,
    effort,
  }: ActualTask,
  number?: number,
): TaskData {
  return {
    id,
    title,
    done,
    ...Object.fromEntries(
      Object.entries({
        eventTime,
        dayPart,
        periodEstimated,
        timeRecordedAt,
        remindAt,
        leadMinutes,
        spanDays,
        autoExpire,
        parentId,
        priority,
        effort,
      }).filter(([, value]) => value !== undefined),
    ),
    ...(dueDate ? { dueDate } : {}),
    ...(number === undefined ? {} : { number }),
  };
}

function tool<Schema extends z.ZodType>(
  description: string,
  schema: Schema,
  run: (input: z.output<Schema>, store: TaskAccess, now: Date) => ToolData,
) {
  return {
    description,
    inputSchema: z.toJSONSchema(schema, { io: "input" }),
    prepare(args: unknown) {
      const parsed = schema.safeParse(args);
      if (!parsed.success) throw new ToolFailure("INVALID_ARGUMENT", "工具参数不符合定义。");
      return (store: TaskAccess, now: Date) => run(parsed.data, store, now);
    },
  };
}

const idField = { id: z.string().min(1).max(200) };
function requireTask(store: TaskAccess, id: string) {
  const task = store.list().find((task) => task.id === id);
  if (!task) throw new ToolFailure("TASK_NOT_FOUND", "当前工作区找不到该任务。");
  return task;
}
function setTaskState(store: TaskAccess, id: string, done: boolean) {
  const existing = requireTask(store, id);
  if (existing.done === done) return { tasks: [taskData(existing)], changed: false };
  const changed = store.update(id, { done });
  if (!changed) throw new ToolFailure("TASK_NOT_FOUND", "当前工作区找不到该任务。");
  return { tasks: [taskData(changed)], changed: true };
}

const registry = {
  add_subtasks: tool(
    "按父任务分组新增子任务。已存在的父任务按原 ID 复用。",
    z.strictObject({
      groupTitle: titleSchema,
      parentId: z.string().optional(),
      dueDate: dateRef.optional(),
      items: z.array(newTask).min(1).max(10),
    }),
    ({ groupTitle, parentId, dueDate, items }, store, now) => {
      const rows = store.list();
      const candidates = rows.filter(
        (t) => !t.parentId && (parentId ? t.id === parentId : t.title === groupTitle),
      );
      if (candidates.length > 1 || (parentId && candidates[0]?.title !== groupTitle))
        throw new ToolFailure("AMBIGUOUS_PARENT", "请先确认要使用哪条父任务。");
      if (
        new Set(items.map((t) => t.title)).size !== items.length ||
        items.some(
          (t) =>
            t.title === groupTitle ||
            rows.some(
              (old) => candidates[0] && old.parentId === candidates[0].id && old.title === t.title,
            ),
        )
      )
        throw new ToolFailure("DUPLICATE_SUBTASK", "父任务下有重名事项，请核对后再添加。");
      const parent =
        candidates[0] ?? store.create(groupTitle, dueDate && resolveDate(dueDate, now));
      if (candidates[0] && dueDate && resolveDate(dueDate, now) !== parent.dueDate) {
        if (parent.dueDate)
          throw new ToolFailure("DATE_CONFLICT", "父任务已有不同截止日期。请先确认是否改期。");
        store.update(parent.id, { dueDate: resolveDate(dueDate, now) });
      }
      const children = store.createMany(
        items.map(({ dueDate, ...item }) => ({
          ...item,
          parentId: parent.id,
          dueDate: dueDate && resolveDate(dueDate, now),
        })),
        now,
      );
      return {
        tasks: [taskData(requireTask(store, parent.id)), ...children.map((t) => taskData(t))],
        changed: true,
      };
    },
  ),
  create: tool("新增一条任务。", newTask, ({ dueDate, ...fields }, store, now) => ({
    tasks: store
      .createMany([{ ...fields, dueDate: dueDate && resolveDate(dueDate, now) }], now)
      .map((item) => taskData(item)),
    changed: true,
  })),
  create_many: tool(
    "一次新增 2 至 10 条任务。",
    z.strictObject({ items: z.array(newTask).min(2).max(10) }),
    ({ items }, store, now) => {
      const added = store.createMany(
        items.map(({ dueDate, ...fields }) => ({
          ...fields,
          dueDate: dueDate && resolveDate(dueDate, now),
        })),
        now,
      );
      return { tasks: added.map((task) => taskData(task)), changed: true };
    },
  ),
  list: tool(
    "查询任务，可筛完成状态、到期或逾期，并按日期排序。",
    z.strictObject(listFields),
    (query, store, now) => {
      const all = store.list();
      const date = query.dueDate && resolveDate(query.dueDate, now);
      const today = localDate(now);
      let results = all
        .map((task, index) => taskData(task, index + 1))
        .filter((task) => {
          const matchesStatus = query.status === "all" || task.done === (query.status === "done");
          if (!matchesStatus || (date && task.dueDate !== date)) return false;
          return !query.overdue || isOverdue(task, today);
        });
      if (query.order) {
        const direction = query.order === "due_asc" ? 1 : -1;
        results = results
          .sort((left, right) => {
            const a = left.dueDate,
              b = right.dueDate;
            if (!a || !b) return Number(!a) - Number(!b);
            return direction * a.localeCompare(b);
          })
          .map((task, index) => ({ ...task, number: index + 1 }));
      }
      return { tasks: results, changed: false, total: all.length };
    },
  ),
  complete: tool(
    "按稳定 ID 完成一项或一批已确认的任务。",
    z.union([z.strictObject(idField), z.strictObject({ ids: z.array(idField.id).min(1) })]),
    (input, store) => {
      if ("id" in input) return setTaskState(store, input.id, true);
      const rows = store.list();
      const ids = new Set(input.ids);
      const selected = input.ids.map((id) => requireTask(store, id));
      if (
        rows.some((row) => !row.done && row.parentId && ids.has(row.parentId) && !ids.has(row.id))
      )
        throw new ToolFailure(
          "UNLISTED_CHILD",
          "其中有父任务包含本批之外的未完成子项，请指明要完成的事项。",
        );
      for (const t of selected) if (!t.done) store.update(t.id, { done: true });
      return {
        tasks: selected.map((t) => taskData(requireTask(store, t.id))),
        changed: selected.some((t) => !t.done),
      };
    },
  ),
  reopen: tool("把已完成任务恢复为待办。", z.strictObject(idField), ({ id }, store) =>
    setTaskState(store, id, false),
  ),
  update: tool(
    "改标题或截止日期，截止日期可使用 clear 清除。",
    z.strictObject({ ...idField, ...updateFields }).refine(validUpdate),
    (input, store, now) => {
      const previous = requireTask(store, input.id);
      const { id, dueDate, ...changes } = input;
      if (
        (input.leadMinutes != null || input.remindAt) &&
        !(dueDate === "clear" ? undefined : dueDate || previous.dueDate)
      )
        throw new ToolFailure("INVALID_ARGUMENT", "请指定提醒日期。");
      if (input.leadMinutes != null && !(input.eventTime || previous.eventTime))
        throw new ToolFailure("INVALID_ARGUMENT", "请先指定活动时刻，再设置提前提醒。");
      const updated = store.update(id, {
        ...changes,
        ...(dueDate === undefined
          ? {}
          : { dueDate: dueDate === "clear" ? null : resolveDate(dueDate, now) }),
      });
      if (!updated) throw new ToolFailure("TASK_NOT_FOUND", "当前工作区找不到该任务。");
      return { tasks: [taskData(updated)], changed: true };
    },
  ),
  delete: tool(
    "按 ID 删除一条任务，或删除已列出的、仍然逾期的待办。",
    z.union([z.strictObject(idField), z.strictObject({ overdueIds: z.array(idField.id).min(1) })]),
    (input, store, now) => {
      const ids = "id" in input ? [input.id] : input.overdueIds;
      const deleted = ids.map((id) => requireTask(store, id));
      if ("overdueIds" in input && deleted.some((task) => !isOverdue(task, localDate(now))))
        throw new ToolFailure("TASK_CHANGED", "清单已变化，请重新查看过期待办。");
      for (const id of ids) {
        if (!store.remove(id)) throw new ToolFailure("TASK_NOT_FOUND", "当前工作区找不到该任务。");
      }
      return { tasks: deleted.map((task) => taskData(task)), changed: true };
    },
  ),
};

export type ToolName = keyof typeof registry;
function isRegistered(toolName: string): toolName is ToolName {
  return Object.hasOwn(registry, toolName);
}
export const toolPlanSchema = z.strictObject({
  steps: z
    .array(
      z.strictObject({ tool: z.string().min(1), arguments: z.record(z.string(), z.unknown()) }),
    )
    .min(1)
    .max(6),
});
export interface TaskToolReceipt extends ToolData {
  tool: ToolName;
}
export type TaskPlanReceipt =
  | {
      executionId: string;
      status: "ok";
      committed: boolean;
      verified: true;
      steps: TaskToolReceipt[];
    }
  | {
      executionId: string;
      status: "error";
      committed: false | "unconfirmed";
      error: { code: string; message: string; step?: number };
    };

export function taskToolDefinitions() {
  return Object.entries(registry).map(([name, { description, inputSchema }]) => ({
    name,
    description,
    inputSchema,
  }));
}

function executePlan(
  tasks: TaskStore,
  payload: unknown,
  now = new Date(),
  guardedTitles?: ReadonlyMap<string, string>,
): TaskPlanReceipt {
  const executionId = randomUUID();
  let step: number | undefined;
  let writeStarted = false;
  try {
    const parsed = toolPlanSchema.safeParse(payload);
    if (!parsed.success) throw new ToolFailure("INVALID_PLAN", "需要提供一至六个有效步骤。");
    const prepared = parsed.data.steps.map(({ tool, arguments: args }, index) => {
      step = index + 1;
      if (!isRegistered(tool)) throw new ToolFailure("UNKNOWN_TOOL", "这个工具未注册。");
      return { tool, prepare: registry[tool].prepare(args) };
    });
    step = undefined;
    const done = tasks.transaction((draft) => {
      if (guardedTitles) {
        const currentTitles = new Map(draft.list().map((task) => [task.id, task.title]));
        for (const [id, title] of guardedTitles) {
          if (currentTitles.get(id) !== title)
            throw new ToolFailure("TASK_CHANGED", "清单已变化，请重新确认原任务。");
        }
      }
      const receipts = prepared.map(({ tool, prepare }, index) => {
        step = index + 1;
        return { tool, ...prepare(draft, now) };
      });
      const changed = receipts.some((receipt) => receipt.changed);
      step = undefined;
      writeStarted = changed;
      return { receipts, changed, expected: draft.list() };
    });
    if (!isDeepStrictEqual(done.expected, tasks.list())) {
      throw new ToolFailure("READBACK_MISMATCH", "写入后回读不一致，请重新查询清单。");
    }
    return {
      executionId,
      status: "ok",
      committed: done.changed,
      verified: true,
      steps: done.receipts,
    };
  } catch (error) {
    return {
      executionId,
      status: "error",
      committed: writeStarted ? "unconfirmed" : false,
      error:
        error instanceof ToolFailure
          ? { code: error.code, message: error.message, step }
          : {
              code: "STORE_ERROR",
              message: "任务存储暂时无法完成请求，请重新查询清单。",
              step,
            },
    };
  }
}

export const runTaskPlan: typeof executePlan = (tasks, payload, now, guarded) => {
  const plan = toolPlanSchema.safeParse(payload);
  if (plan.success)
    for (const step of plan.data.steps)
      emitTrace({
        type: "tool",
        name: "todo_" + step.tool,
        detail: "调用 · " + JSON.stringify(step.arguments),
      });
  const receipt = executePlan(tasks, payload, now, guarded);
  if (receipt.status === "error")
    emitTrace({
      type: "tool",
      name: "执行回执",
      detail: receipt.error.message + " · " + receipt.executionId,
    });
  else
    for (const step of receipt.steps)
      emitTrace({
        type: "tool",
        name: "todo_" + step.tool,
        detail: "已回读 · " + receipt.executionId + " · " + JSON.stringify(step.tasks),
      });
  return receipt;
};
