import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { dayParts } from "./task-time.ts";
import { localMinute } from "../shared/task-time.ts";

export const dueDateSchema = z.iso.date();
export const clockTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
export const planningFields = {
  priority: z.enum(["高", "中", "低"]).optional(),
  effort: z.enum(["小", "中", "大"]).optional(),
};
export const scheduleFields = {
  dayPart: z.enum(dayParts).optional(),
  periodEstimated: z.boolean().optional(),
  eventTime: clockTime.optional(),
  remindAt: clockTime.nullable().optional(),
  leadMinutes: z.int().min(0).max(10080).nullable().optional(),
  spanDays: z.int().min(0).max(31).optional(),
  autoExpire: z.boolean().optional(),
};
const storedTask = z.looseObject({
  // Older workspaces can contain their own values for these extension fields.
  priority: z.unknown().optional(),
  effort: z.unknown().optional(),
  parentId: z.string().optional(),
  ...scheduleFields,
  timeRecordedAt: z.iso.datetime({ local: true, precision: -1 }).optional(),
  firedAt: z.string().optional(),
  id: z.string(),
  title: z.string(),
  done: z.boolean(),
  dueDate: dueDateSchema.optional(),
});
const taskList = z.array(storedTask);
type Task = z.infer<typeof storedTask>;
type NewTask = Pick<
  Task,
  "title" | "dueDate" | "parentId" | keyof typeof scheduleFields | keyof typeof planningFields
>;
type TaskChanges = Partial<
  Pick<
    Task,
    "title" | "done" | "firedAt" | keyof typeof scheduleFields | keyof typeof planningFields
  >
> & { dueDate?: string | null };

export interface TaskAccess {
  list(): Task[];
  create(title: string, dueDate?: string): Task;
  createMany(entries: NewTask[], now?: Date): Task[];
  update(id: string, changes: TaskChanges): Task | undefined;
  remove(id: string): boolean;
}

export interface TaskStore extends TaskAccess {
  transaction<Result>(apply: (draft: TaskAccess) => Result): Result;
}

function taskAccess(list: () => Task[], save: (tasks: Task[]) => void): TaskAccess {
  function changeStatus(task: Task, done: boolean) {
    const { firedAt: _alarm, ...rest } = task;
    return { ...rest, done };
  }
  function syncParent(rows: Task[], parentId: string | undefined) {
    if (!parentId) return rows;
    const children = rows.filter((t) => t.parentId === parentId);
    if (!children.length) return rows;
    const done = children.every((t) => t.done);
    return rows.map((t) => (t.id === parentId && t.done !== done ? changeStatus(t, done) : t));
  }
  function createMany(entries: NewTask[], now = new Date()) {
    const recordedAt = localMinute(now);
    const created = entries.map(({ title, dueDate, ...schedule }) => ({
      ...Object.fromEntries(Object.entries(schedule).filter(([, value]) => value !== undefined)),
      id: randomUUID(),
      title,
      done: false,
      ...(schedule.periodEstimated || (!dueDate && (schedule.dayPart || schedule.eventTime))
        ? { timeRecordedAt: recordedAt }
        : {}),
      ...(dueDate ? { dueDate } : {}),
    }));
    let rows = [...list(), ...created];
    for (const id of new Set(entries.map((t) => t.parentId))) rows = syncParent(rows, id);
    save(rows);
    return created;
  }

  return {
    list,
    createMany,
    create(title, dueDate) {
      return createMany([{ title, dueDate }])[0];
    },

    update(id, changes) {
      const tasks = list();
      const index = tasks.findIndex((item) => item.id === id);
      if (index === -1) return undefined;

      const { dueDate, ...fields } = changes;
      const task = { ...tasks[index], ...fields };
      if (changes.dayPart && !changes.periodEstimated) delete task.periodEstimated;
      if (changes.eventTime) {
        delete task.dayPart;
        delete task.periodEstimated;
      } else if (changes.dayPart) delete task.eventTime;
      if (dueDate === null) delete task.dueDate;
      else if (dueDate !== undefined) task.dueDate = dueDate;
      if (!task.timeRecordedAt && !task.dueDate && (changes.dayPart || changes.eventTime))
        task.timeRecordedAt = localMinute(new Date());
      if (changes.remindAt) delete task.leadMinutes;
      if (changes.leadMinutes != null) delete task.remindAt;
      if (
        (changes.dueDate !== undefined && changes.dueDate !== tasks[index].dueDate) ||
        task.eventTime !== tasks[index].eventTime ||
        task.remindAt !== tasks[index].remindAt ||
        task.leadMinutes !== tasks[index].leadMinutes ||
        changes.done === true
      )
        delete task.firedAt;
      const rows = tasks.map((item, position) => {
        if (position === index) return task;
        if (item.parentId === id && changes.done !== undefined && item.done !== changes.done)
          return changeStatus(item, changes.done);
        return item;
      });
      save(syncParent(rows, task.parentId));
      return task;
    },

    remove(id) {
      const tasks = list();
      const remaining = tasks.filter((task) => task.id !== id);
      if (remaining.length === tasks.length) return false;

      const detached = remaining.map((t) => {
        if (t.parentId !== id) return t;
        const { parentId: _parent, ...rest } = t;
        return rest;
      });
      save(syncParent(detached, tasks.find((t) => t.id === id)?.parentId));
      return true;
    },
  };
}

export function createJsonTaskStore(filename: string): TaskStore {
  function list(): Task[] {
    if (!existsSync(filename)) return [];
    return taskList.parse(JSON.parse(readFileSync(filename, "utf8"))).map((task) => {
      const legacy = /^(.*)（(?:(\d\d:\d\d)|可能顺延至 (\d{4}-\d\d-\d\d))）$/.exec(task.title);
      if (!legacy || task.eventTime || task.spanDays !== undefined) return task;
      if (legacy[2] && clockTime.safeParse(legacy[2]).success)
        return { ...task, title: legacy[1], eventTime: legacy[2] };
      if (legacy[3] && task.dueDate) {
        const days = (Date.parse(legacy[3]) - Date.parse(task.dueDate)) / 86400000;
        if (Number.isInteger(days) && days >= 0 && days <= 31)
          return { ...task, title: legacy[1], spanDays: days };
      }
      return task;
    });
  }

  // 同一服务进程内同步完成读写；替换文件前，原清单始终完整可读。
  function save(tasks: Task[]) {
    mkdirSync(dirname(filename), { recursive: true });
    const temporary = filename + "." + randomUUID() + ".tmp";
    try {
      writeFileSync(temporary, JSON.stringify(tasks, null, 2) + "\n", { flag: "wx" });
      renameSync(temporary, filename);
    } finally {
      rmSync(temporary, { force: true });
    }
  }

  return {
    ...taskAccess(list, save),
    transaction(apply) {
      let pending = list();
      let changed = false;
      const draft = taskAccess(
        () => pending,
        (next) => {
          pending = next;
          changed = true;
        },
      );
      const result = apply(draft);
      if (changed) save(pending);
      return result;
    },
  };
}
