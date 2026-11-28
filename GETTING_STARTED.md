# 本地开发指南

## 启动

安装 Node.js 24.12 或更高版本（含 npm），在本项目根目录执行以下命令。

```sh
npm ci
npm run dev
```

浏览器打开 <http://127.0.0.1:3000>。前后端共用这个地址，修改服务端代码后服务会自动重启。修改聊天界面的 TSX 后，在另一个终端运行 `npm run build` 并刷新页面。若 3000 端口已占用，可以用 `PORT=3001 npm run dev` 指定其他端口（macOS / Linux）。

## 接入模型

1. 在项目根目录将 `.env.example` 复制为 `.env`。
2. 填写硅基流动的 `SILICONFLOW_API_KEY` 或 DeepSeek 官方的 `DEEPSEEK_API_KEY`。同时填写时，可将 `TODO_PROVIDER` 设为 `siliconflow` 或 `deepseek`。留空时优先使用硅基流动。
3. 重启开发服务。只有发起模型请求才会产生调用费用。两个模型名都可以在 `.env` 中覆盖。

## 指定本地工作区

打开页面后，选择默认工作区或输入本机完整路径。支持中文和空格。路径变更从页面顶部的「切换工作区」完成。

命令行可选设置服务的默认工作区。

```powershell
npm run dev -- --workspace "E:\小明数据\面试演示"
```

工作区不存在时自动创建，首次添加任务时写入 `tasks.json`。命令行的相对路径基于当前项目根目录解析。已构建时可以用 `npm start -- --workspace "<目录>"`。

启动参数 `--workspace` 优先，其次是 `.env` 或运行环境中的 `TODO_WORKSPACE`，再其次是已有的 `TODO_DATA_FILE` 文件路径。都留空时使用项目根目录的 `data/tasks.json`。需要沿用该清单时，可以显式指定 `--workspace "./data"`。

自动化可向 `POST /api/workspace` 发送 JSON 对象 `{"directory":null}` 获取默认工作区，或把 `directory` 设成本机完整路径。响应包含 `id` 和 `path`。将 `id` 放进后续任务和聊天请求的 `X-Todo-Workspace` 请求头即可访问所选工作区。服务器重启后重新请求工作区 ID。省略请求头时使用服务的默认工作区。

## 代码入口

| 文件                                         | 用途                                       |
| -------------------------------------------- | ------------------------------------------ |
| [src/App.tsx](src/App.tsx)                   | 聊天界面，发送当前页面的对话历史并显示回复 |
| [server/index.ts](server/index.ts)           | 接入智能体与任务存储，启动服务             |
| [server/agent.ts](server/agent.ts)           | 候选人实现入口，接收消息数组，返回回复文本 |
| [server/model.ts](server/model.ts)           | 硅基流动与 DeepSeek 的服务端模型配置       |
| [server/tasks.ts](server/tasks.ts)           | 任务 API 的输入校验和 HTTP 响应            |
| [server/app.ts](server/app.ts)               | 接收对话历史，调用智能体并挂载任务 API     |
| [server/task-store.ts](server/task-store.ts) | 读写本地 JSON 任务清单                     |
| [server/openapi.yaml](server/openapi.yaml)   | 任务请求和响应的完整定义                   |

## 手动验证接口

启动服务后，在另一个终端发送聊天消息。

```sh
curl -sS http://127.0.0.1:3000/api/chat \
  -H 'Content-Type: application/json' \
  -d '{"messages":[{"role":"user","content":"我有哪些任务？"}]}'
```

响应中的 `reply` 字段是小明的回复。后续请求可在 `messages` 中按顺序传入之前的用户消息和小明的回复，再追加最新的用户消息。

创建一条任务，然后检查列表。

```sh
curl -sS http://127.0.0.1:3000/api/tasks \
  -H 'Content-Type: application/json' \
  -d '{"title":"买牛奶"}'
curl -sS http://127.0.0.1:3000/api/tasks
```

首次创建任务时，服务在所选工作区中写入 `tasks.json`。重启服务后可在同一工作区查询这些任务。网页会话单独保存在工作区的 `conversations/` 目录，刷新后可从左侧会话列表继续。

## 本地检查

```sh
npm test
npm run typecheck
npm run lint
npm run fmt:check
npm run build
```

测试使用独立的临时目录。要预览构建产物，先停止开发服务，再运行 `npm start` 并打开同一地址。
