import { accessSync, constants, mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

export function openWorkspace(cliDirectory: string | undefined, env: NodeJS.ProcessEnv) {
  if (cliDirectory !== undefined && !cliDirectory.trim()) {
    throw new Error("--workspace 需要一个非空目录路径。");
  }
  const directory = cliDirectory ?? env.TODO_WORKSPACE?.trim();
  const taskFile = resolve(
    directory ? join(directory, "tasks.json") : env.TODO_DATA_FILE?.trim() || "data/tasks.json",
  );
  const path = dirname(taskFile);
  try {
    mkdirSync(path, { recursive: true });
    accessSync(path, constants.W_OK);
    const canonical = realpathSync(path);
    return { path: canonical, taskFile: join(canonical, basename(taskFile)) };
  } catch {
    throw new Error(`无法打开工作区「${path}」。请指定一个可写目录。`);
  }
}

export function openLocalWorkspace(directory: string) {
  const absoluteLocal =
    process.platform === "win32"
      ? /^[A-Za-z]:[\\/]/.test(directory)
      : isAbsolute(directory) && !directory.startsWith("//");
  if (!absoluteLocal) {
    throw new Error("请输入本机的完整目录路径。");
  }
  return openWorkspace(directory, {});
}
