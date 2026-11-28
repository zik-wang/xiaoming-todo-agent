import { z } from "zod";
import { emitTrace } from "./trace.ts";
import { recordingPreferences, topicOf } from "./preferences.ts";
import { taskToolDefinitions } from "./task-harness.ts";

export const capabilitySchema = z.strictObject({ action: z.literal("capabilities") });
export const listRulesSchema = z.strictObject({ action: z.literal("list_preferences") });
export const setRulesSchema = z.strictObject({
  action: z.literal("set_preferences"),
  topics: z.array(z.string().trim().min(1).max(100)).min(1).max(12),
  blocked: z.boolean(),
});
export const workspaceCommand = z.discriminatedUnion("action", [
  capabilitySchema,
  listRulesSchema,
  setRulesSchema,
]);
type WorkspaceCommand = z.infer<typeof workspaceCommand>;
export type Preferences = ReturnType<typeof recordingPreferences>;
export const workspaceTools = [
  {
    name: "capabilities",
    description: "查看可用工具、工作区记录偏好和对话草拟能力。",
    schema: capabilitySchema.omit({ action: true }),
    readOnly: true,
  },
  {
    name: "list_preferences",
    description: "查看这个工作区的长期禁记类别。",
    schema: listRulesSchema.omit({ action: true }),
    readOnly: true,
  },
  {
    name: "set_preferences",
    description: "禁止或恢复记录一组类别，仅修改当前工作区的聊天记录偏好。",
    schema: setRulesSchema.omit({ action: true }),
    readOnly: false,
  },
] as const;

export function runWorkspaceCommand(prefs: Preferences, command: WorkspaceCommand) {
  if (command.action === "set_preferences")
    prefs.setMany(command.topics.map(topicOf), command.blocked);
  const topics = prefs.list();
  emitTrace({
    type: "tool",
    name: "todo_" + command.action,
    detail:
      command.action === "capabilities"
        ? "读取能力目录"
        : "当前记录偏好 · " + JSON.stringify(topics),
  });
  if (command.action === "capabilities") {
    const descriptions = [
      ...taskToolDefinitions().map((t) => ({ name: "todo_" + t.name, description: t.description })),
      { name: "todo_run_plan", description: "原子执行多步待办操作。" },
      ...workspaceTools.map((t) => ({ name: "todo_" + t.name, description: t.description })),
    ];
    return {
      topics,
      tools: descriptions.map((t) => t.name),
      descriptions,
      conversation: [
        "根据用户给出的材料和约束生成文本，继续修改或换一种方案。",
        "网页支持添加或拖入 PDF、Word、Excel、PowerPoint、ZIP、JPG、PNG，也可粘贴截图。本机识别文字后可问答或提取待办，附件草稿确认后才写入。",
      ],
      scheduling:
        "支持改期、固定或提前提醒，以及按设置清理过期任务。聊天新增和单项改期与未完成任务同日同钟点时，会先询问如何处理。提醒需要运行本机服务，页面打开时显示。",
      help: "可以管理待办、安排日期和提醒、自定义工作区记录偏好，也可以直接和我讨论、拆解问题、写作和改稿。外部客户端可通过 MCP 发现并调用工作区工具。",
    };
  }
  if (command.action === "list_preferences")
    return {
      topics,
      help: topics.length
        ? "这个工作区不自动记录：" + topics.join("、") + "。"
        : "这个工作区还没有设置记录偏好。",
    };
  return {
    topics,
    help:
      (command.blocked ? "以后会跳过" : "已恢复记录") +
      command.topics.map((t) => "「" + topicOf(t) + "」").join("、") +
      "。",
  };
}

// Open-ended questions are still sent to the semantic planner. This guard
// additionally prevents actionable examples in a brainstorming turn from writing.
export function exploring(text: string) {
  return /(?:有什么|有哪些|给我(?:几个|一些|两种|一份)?)(?:建议|方案|思路|点子|例子)|(?:帮我|先|一起)(?:想想|想几| brainstorm|举例|设计|草拟|拟定|构思)|(?:能否|能够|可不可以|可以|能不能|怎么|如何).{0,30}(?:自定义|标注|制定规则|设置偏好|排除|禁记)|(?:只讨论|先讨论|先别执行|先别保存|先不设置)/u.test(
    text,
  );
}
