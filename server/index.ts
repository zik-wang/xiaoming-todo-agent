import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { recordingPreferences } from "./preferences.ts";
import { parseArgs } from "node:util";
import { createAgent } from "./agent.ts";
import { createApp } from "./app.ts";
import { createJsonModel, getModelConfig } from "./model.ts";
import { createJsonTaskStore } from "./task-store.ts";
import { openLocalWorkspace, openWorkspace } from "./workspace.ts";

import { tickSchedule } from "./scheduler.ts";

function main() {
  const { values } = parseArgs({
    options: { workspace: { type: "string" }, help: { type: "boolean" } },
  });
  if (values.help) {
    console.log('npm start -- --workspace "可写目录"');
    console.log("也可在 .env 中设置 TODO_WORKSPACE。默认使用源码目录下的 data。");
    return;
  }

  const workspace = openWorkspace(values.workspace, process.env);
  const tasks = createJsonTaskStore(workspace.taskFile);
  const stores = new Map([[workspace.taskFile, tasks]]);
  const sweep = () => {
    for (const store of stores.values()) {
      try {
        tickSchedule(store);
      } catch {
        console.error("工作区定时任务读取失败，将自动重试。");
      }
    }
  };
  sweep();
  setInterval(sweep, 2000).unref();
  const config = getModelConfig();
  const plan = createJsonModel(config.provider, config.model);
  const preferences = recordingPreferences(join(workspace.path, "recording-preferences.json"));
  const app = createApp({
    preferences,
    reply: createAgent(tasks, plan, undefined, preferences),
    tasks,
    workspace: {
      path: workspace.path,
      open(directory) {
        const opened = openLocalWorkspace(directory);
        const store = createJsonTaskStore(opened.taskFile);
        try {
          store.list();
        } catch {
          throw new Error("目录中已有无法读取的 tasks.json。请检查文件或选择其他目录。");
        }
        stores.set(opened.taskFile, store);
        tickSchedule(store);
        const preferences = recordingPreferences(join(opened.path, "recording-preferences.json"));
        return {
          preferences,
          path: opened.path,
          tasks: store,
          reply: createAgent(store, plan, undefined, preferences),
        };
      },
    },
  });
  const port = Number(process.env.PORT || 3000);
  const server = app.listen(port, "127.0.0.1");
  server.once("error", (error: NodeJS.ErrnoException) => {
    console.error(error.code === "EADDRINUSE" ? `端口 ${port} 已有服务在运行。` : error.message);
    process.exitCode = 1;
  });
  server.once("listening", () => {
    const address = server.address() as AddressInfo;
    console.log(`小明智能体已启动：http://127.0.0.1:${address.port}\n工作区：${workspace.path}`);
  });
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "无法启动服务。");
  process.exitCode = 1;
}
