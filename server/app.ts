import { randomUUID } from "node:crypto";
import { traceScope } from "./trace.ts";
import { recognizeAttachment } from "./attachment-input.ts";
import type { StreamFrame, TraceEvent } from "../shared/trace.ts";
import { conversations, conversationId } from "./conversations.ts";
import { resolve } from "node:path";
import express, { type ErrorRequestHandler } from "express";
import { z } from "zod";
import { chatRequestSchema, type ChatMessage } from "../shared/chat.ts";
import { ModelUnavailableError } from "./agent.ts";
import { runTaskPlan } from "./task-harness.ts";
import type { TaskStore } from "./task-store.ts";
import { taskRouter } from "./tasks.ts";
import { recordingPreferences } from "./preferences.ts";
import { type Preferences, runWorkspaceCommand, workspaceCommand } from "./workspace-tools.ts";

interface AppDependencies {
  preferences?: Preferences;
  reply(messages: ChatMessage[]): Promise<string>;
  tasks: TaskStore;
  workspace?: {
    path: string;
    open(directory: string): {
      path: string;
      tasks: TaskStore;
      reply: AppDependencies["reply"];
      preferences?: Preferences;
    };
  };
}

const workspaceInput = z.strictObject({ directory: z.string().trim().min(1).max(4096).nullable() });

export function createApp({
  reply,
  tasks,
  workspace,
  preferences = recordingPreferences(),
}: AppDependencies) {
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  const defaults = {
    reply,
    tasks,
    preferences,
    router: taskRouter(tasks),
    chats: workspace && conversations(workspace.path),
    path: workspace?.path,
  };
  const selected = new Map<string, typeof defaults>();
  const workspaceIds = new Map<string, string>();

  if (workspace) {
    app.use("/api", (req, res, next) => {
      const origin = req.get("origin");
      if (
        !["localhost", "127.0.0.1"].includes(req.hostname) ||
        (origin && origin !== req.protocol + "://" + req.get("host"))
      ) {
        return res.status(403).json({ error: "请在本机小明页面访问接口。" });
      }
      next();
    });
    app.post("/api/workspace", (req, res) => {
      const input = workspaceInput.safeParse(req.body);
      if (!req.is("application/json") || !input.success) {
        return res.status(400).json({ error: "请提供工作区目录。" });
      }
      if (input.data.directory === null) {
        return res.json({ id: "default", path: workspace.path });
      }
      try {
        const opened = workspace.open(input.data.directory);
        let id = workspaceIds.get(opened.path);
        if (!id) {
          id = randomUUID();
          workspaceIds.set(opened.path, id);
          selected.set(id, {
            preferences: opened.preferences ?? recordingPreferences(),
            reply: opened.reply,
            tasks: opened.tasks,
            router: taskRouter(opened.tasks),
            chats: conversations(opened.path),
            path: opened.path,
          });
        }
        return res.json({ id, path: opened.path });
      } catch (error) {
        return res.status(400).json({
          error: error instanceof Error ? error.message : "无法打开所选工作区。",
        });
      }
    });
  }

  app.use(
    [
      "/api/chat",
      "/api/attachments",
      "/api/conversations",
      "/api/tasks",
      "/api/tool-plan",
      "/api/workspace-tool",
    ],
    (req, res, next) => {
      const id = req.get("x-todo-workspace");
      const scope = !id || id === "default" ? defaults : selected.get(id);
      if (!scope) return res.status(409).json({ error: "工作区会话已失效，请重新选择工作区。" });
      res.locals.scope = scope;
      next();
    },
  );

  app.post(
    "/api/attachments/read",
    express.raw({ type: "application/octet-stream", limit: "12mb" }),
    async (req, res) => {
      try {
        const name =
          decodeURIComponent(req.get("x-file-name") ?? "")
            .split(/[\\/]/u)
            .pop() ?? "";
        if (!name || name.length > 240 || !Buffer.isBuffer(req.body) || !req.body.length)
          return res.status(400).json({ error: "请选择有效文件" });
        res.json(
          await recognizeAttachment(name, req.body, (res.locals.scope as typeof defaults).path),
        );
      } catch (e) {
        res.status(422).json({ error: e instanceof Error ? e.message : "识别失败" });
      }
    },
  );
  app.get("/api/conversations", (_req, res) =>
    res.json((res.locals.scope as typeof defaults).chats?.list() ?? []),
  );
  app.get("/api/conversations/:id", (req, res) => {
    const chat = (res.locals.scope as typeof defaults).chats?.load(req.params.id);
    return chat ? res.json(chat) : res.status(404).json({ error: "未找到这段对话。" });
  });
  app.post("/api/chat", async (req, res) => {
    const input = chatRequestSchema.safeParse(req.body);
    if (!input.success) {
      return res.status(400).json({ error: "请提供对话记录，并以用户消息结尾。" });
    }
    const scope = res.locals.scope as typeof defaults;
    const id = req.get("x-todo-conversation");
    const version = req.get("x-todo-revision");
    if (id && (!scope.chats || !conversationId.test(id) || !/^\d+$/.test(version ?? "")))
      return res.status(400).json({ error: "对话编号或版本无效。" });
    const turn = id
      ? scope.chats!.begin(id, Number(version), input.data.messages.at(-1)!)
      : undefined;
    if (id && !turn) return res.status(409).json({ error: "此对话有新消息，请刷新后查看。" });
    const history = turn?.messages ?? input.data.messages;
    if (req.get("accept")?.includes("application/x-ndjson")) {
      res.set({
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
      });
      res.flushHeaders();
      const events: TraceEvent[] = [];
      const send = (event: StreamFrame) => {
        if (turn && (event.type === "tool" || event.type === "phase")) events.push(event);
        if (!res.destroyed) res.write(JSON.stringify(event) + "\n");
      };
      let final: Extract<StreamFrame, { type: "answer" | "error" }>;
      try {
        final = { type: "answer", reply: await traceScope.run(send, () => scope.reply(history)) };
      } catch (error) {
        const message =
          error instanceof ModelUnavailableError ? error.message : "处理失败，请刷新清单核对状态。";
        final = { type: "error", message };
      }
      try {
        turn?.finish(final.type === "answer" ? final.reply : final.message, events);
        send(final);
      } catch {
        send({ type: "error", message: "对话保存失败。请先核对清单，再继续操作。" });
      }
      res.end();
      return;
    }
    let answer: string;
    try {
      answer = await scope.reply(history);
    } catch (error) {
      turn?.finish("上次回复中断了，请先核对任务清单。", []);
      throw error;
    }
    turn?.finish(answer, []);
    res.json({ reply: answer });
  });

  app.post("/api/tool-plan", (req, res) => {
    const scope = res.locals.scope as typeof defaults;
    res.json(runTaskPlan(scope.tasks, req.body));
  });
  app.post("/api/workspace-tool", (req, res) => {
    const parsed = workspaceCommand.safeParse(req.body);
    const executionId = randomUUID();
    if (!parsed.success)
      return res.status(400).json({
        executionId,
        status: "error",
        committed: false,
        error: { code: "INVALID_ARGUMENTS", message: "工作区工具参数不符合定义。" },
      });
    const scope = res.locals.scope as typeof defaults;
    const data = runWorkspaceCommand(scope.preferences, parsed.data);
    return res.json({
      executionId,
      status: "ok",
      verified: true,
      steps: [{ tool: parsed.data.action, ...data }],
    });
  });

  app.use("/api/tasks", (req, res, next) => {
    const scope = res.locals.scope as typeof defaults;
    scope.router(req, res, next);
  });
  app.use("/api", (_req, res) => res.status(404).json({ error: "接口不存在。" }));
  app.use(handleApiError);

  app.use(express.static(resolve("public")));
  app.get("/assets/chat.js", (_req, res) => res.sendFile(resolve("dist/chat.js")));
  return app;
}

const handleApiError: ErrorRequestHandler = (error, req, res, _next) => {
  if (error instanceof ModelUnavailableError) {
    return res.status(503).json({ error: error.message });
  }
  if (error.type === "entity.parse.failed") {
    return res.status(400).json({ error: "请求需要使用有效的 JSON。" });
  }
  if (error.type === "entity.too.large") {
    return res
      .status(413)
      .json({
        error: req.path.includes("attachments")
          ? "单个文件上限为 12 MB。"
          : "对话太长，请新建对话或减少附件内容。",
      });
  }
  console.error(error);
  res.status(500).json({ error: "服务暂时无法处理请求，请稍后重试。" });
};
