import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { taskToolDefinitions, toolPlanSchema } from "./task-harness.ts";
import { workspaceTools } from "./workspace-tools.ts";

const { values } = parseArgs({
  options: {
    url: { type: "string", default: "http://127.0.0.1:3000" },
    workspace: { type: "string" },
  },
});
if (!values.workspace?.trim()) throw new Error("MCP 启动时需要 --workspace 指定本机工作区。");
const workspace = values.workspace;
const origin = new URL(values.url!);
if (
  origin.protocol !== "http:" ||
  !["127.0.0.1", "localhost"].includes(origin.hostname) ||
  origin.username ||
  origin.password ||
  origin.pathname !== "/" ||
  origin.search ||
  origin.hash
) {
  throw new Error("--url 必须指向运行中的本机小明服务。");
}

const planTool = "todo_run_plan";
const definitions = taskToolDefinitions();
const tools = [
  ...workspaceTools.map((t) => ({
    name: "todo_" + t.name,
    description: t.description,
    inputSchema: { ...z.toJSONSchema(t.schema), type: "object" as const },
    annotations: { readOnlyHint: t.readOnly, destructiveHint: false },
  })),
  ...definitions.map(({ name, description, inputSchema }) => ({
    name: "todo_" + name,
    description,
    inputSchema: { ...inputSchema, type: "object" as const },
    annotations: { readOnlyHint: name === "list", destructiveHint: name === "delete" },
  })),
  {
    name: planTool,
    description:
      "按顺序执行一至六个已注册待办工具。每个步骤使用无 todo_ 前缀的名称和参数，任务引用来自查询得到的真实 ID。任一步出错时保留原清单。",
    inputSchema: { ...z.toJSONSchema(toolPlanSchema, { io: "input" }), type: "object" as const },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
];

let workspaceId: string | undefined;
function result(payload: Record<string, unknown>) {
  return {
    isError: payload.status === "error",
    structuredContent: payload,
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
  };
}
function failure(code: string, message: string, committed: false | "unconfirmed" = false) {
  return result({
    executionId: randomUUID(),
    status: "error",
    committed,
    error: { code, message },
  });
}
function post(path: string, body: unknown, signal: AbortSignal, id?: string) {
  return fetch(new URL(path, origin), {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(id ? { "X-Todo-Workspace": id } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  });
}

const server = new Server(
  { name: "xiaoming-todo", version: "1.0.0" },
  { capabilities: { tools: {} } },
);
server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async ({ params }, context) => {
  const name = params.name;
  const args = params.arguments ?? {};
  const tool = definitions.find((definition) => name === "todo_" + definition.name);
  const workspaceTool = workspaceTools.find((t) => "todo_" + t.name === name);
  if (!tool && !workspaceTool && name !== planTool)
    return failure("UNKNOWN_TOOL", "这个工具未注册。");
  if (workspaceTool && !workspaceTool.schema.safeParse(args).success)
    return failure("INVALID_ARGUMENTS", "工作区工具参数不符合定义。");
  if (!workspaceId) {
    try {
      const response = await post("/api/workspace", { directory: workspace }, context.signal);
      const payload = await response.json();
      if (!response.ok || typeof payload.id !== "string") {
        return failure("WORKSPACE_UNAVAILABLE", "无法打开 MCP 指定的工作区，请检查目录。");
      }
      workspaceId = payload.id;
    } catch {
      return failure("WORKSPACE_UNAVAILABLE", "请先启动本机小明服务，再检查 MCP 工作区配置。");
    }
  }
  try {
    const body = workspaceTool
      ? { ...args, action: workspaceTool.name }
      : tool
        ? { steps: [{ tool: tool.name, arguments: args }] }
        : args;
    const response = await post(
      workspaceTool ? "/api/workspace-tool" : "/api/tool-plan",
      body,
      context.signal,
      workspaceId,
    );
    if (response.status === 409) {
      workspaceId = undefined;
      return failure("WORKSPACE_EXPIRED", "小明服务已重启。可以重新调用并打开原工作区。");
    }
    const receipt = await response.json();
    if (
      !response.ok ||
      !receipt ||
      typeof receipt.executionId !== "string" ||
      !(
        receipt.status === "error" ||
        (receipt.status === "ok" && receipt.verified === true && Array.isArray(receipt.steps))
      )
    ) {
      return failure(
        "RECEIPT_UNCONFIRMED",
        "未收到可验证的工具回执，请查询当前清单。",
        "unconfirmed",
      );
    }
    return result(receipt);
  } catch {
    return failure(
      "RECEIPT_UNCONFIRMED",
      "工具连接中断，写入结果未确认，请先查询当前清单。",
      "unconfirmed",
    );
  }
});
await server.connect(new StdioServerTransport());
