import { Router } from "express";
import { z } from "zod";
import { planningFields, scheduleFields, dueDateSchema, type TaskStore } from "./task-store.ts";

const createTaskSchema = z.strictObject({
  ...planningFields,
  ...scheduleFields,
  title: z.string().trim().min(1).max(200),
  dueDate: dueDateSchema.optional(),
});
const updateTaskSchema = createTaskSchema
  .partial()
  .extend({ done: z.boolean().optional(), dueDate: dueDateSchema.nullable().optional() })
  .refine((changes) => Object.keys(changes).length > 0);

const taskNotFound = { error: "找不到这条任务。" };

export function taskRouter(tasks: TaskStore) {
  const router = Router();

  router.get("/", (_req, res) => {
    res.json(tasks.list());
  });

  router.post("/", (req, res) => {
    const input = createTaskSchema.safeParse(req.body);
    if (!input.success) {
      return res
        .status(400)
        .json({ error: "请提供 1 至 200 个字符的标题，以及可选的 YYYY-MM-DD 截止日期。" });
    }
    res.status(201).json(tasks.createMany([input.data])[0]);
  });

  router.patch("/:id", (req, res) => {
    const input = updateTaskSchema.safeParse(req.body);
    if (!input.success) {
      return res.status(400).json({ error: "请提供有效的 title、done 或 dueDate 字段。" });
    }

    const updated = tasks.update(req.params.id, input.data);
    if (!updated) return res.status(404).json(taskNotFound);
    res.json(updated);
  });

  router.delete("/:id", (req, res) => {
    if (!tasks.remove(req.params.id)) return res.status(404).json(taskNotFound);
    res.sendStatus(204);
  });

  return router;
}
