import { Worker } from "node:worker_threads";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Attachment } from "../shared/chat.ts";

let active = 0;
export async function recognizeAttachment(
  name: string,
  data: Buffer,
  workspace = tmpdir(),
): Promise<Attachment> {
  if (active >= 3) throw Error("正在识别其他文件，请稍后重试");
  active++;
  let temp: string | undefined;
  let worker: Worker | undefined;
  try {
    await mkdir(workspace, { recursive: true });
    temp = await mkdtemp(join(workspace, ".attachment-"));
    worker = new Worker(new URL("./attachment-worker.mjs", import.meta.url), {
      workerData: { name, data, temp },
      resourceLimits: { maxOldGenerationSizeMb: 400 },
    });
    const runner = worker;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("文件识别超时，请拆分后重试")), 90000);
      runner.once("message", (m) => {
        clearTimeout(timer);
        if (m.error) reject(Error(m.error));
        else resolve(m);
      });
      runner.once("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      runner.once("exit", () => {
        clearTimeout(timer);
        reject(Error("文件识别进程已退出"));
      });
    });
  } finally {
    active--;
    await worker?.terminate();
    if (temp) await rm(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}
