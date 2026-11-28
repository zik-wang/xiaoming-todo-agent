import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { z } from "zod";
import type { ChatMessage } from "../shared/chat.ts";

const topics = z.array(z.string().min(1).max(100));
export function recordingPreferences(file?: string) {
  let memory: string[] = [];
  let saved = false;
  const list = () =>
    file && existsSync(file) ? topics.parse(JSON.parse(readFileSync(file, "utf8"))) : [...memory];
  function setMany(names: string[], blocked: boolean) {
    const rules = new Set(list());
    for (const topic of names) {
      if (blocked) rules.add(topic);
      else rules.delete(topic);
    }
    const next = topics.parse([...rules]);
    if (file) {
      const tmp = file + "." + randomUUID() + ".tmp";
      try {
        writeFileSync(tmp, JSON.stringify(next) + "\n", { flag: "wx" });
        renameSync(tmp, file);
      } finally {
        rmSync(tmp, { force: true });
      }
    }
    memory = next;
    saved = true;
  }
  return {
    list,
    initialized: () => (file ? existsSync(file) : saved),
    setMany,
    set: (topic: string, blocked: boolean) => setMany([topic], blocked),
  };
}

const bathroom = "如厕";
// Match the activity itself. A plumber fixing a toilet is a different task.
const bathroomOnly =
  /^(?:我|今天|明天|后天|早上|上午|中午|下午|晚上|等会儿?|待会儿?|现在|需要|打算|准备|想要?|还要|要|再|去|一下|\s)*(?:上(?:个|趟|一下)?(?:厕所|洗手间|卫生间)|去(?:趟|个)?(?:厕所|洗手间|卫生间)|大小便|大便|小便|拉屎|撒尿|尿尿|解手|如厕|方便一下)(?:了|一下|吧)?[。！!\s]*$/u;
export function topicOf(text: string) {
  const name = text.trim().replace(/^[「“]|[」”]$/gu, "");
  return bathroomOnly.test(name) ? bathroom : name;
}
export function isIncidental(text: string) {
  return bathroomOnly.test(text) && !/明天|后天|下午|上午|晚上|早上|中午/u.test(text);
}
export function blockedTopic(text: string, rules: string[]) {
  const name = topicOf(text);
  return rules.find(
    (rule) =>
      rule === name ||
      (rule !== bathroom &&
        name.endsWith(rule) &&
        /^(?:我|今天|明天|后天|上午|下午|晚上|需要|准备|打算|想|要|去|再|帮我记一下)*$/u.test(
          name.slice(0, -rule.length),
        )),
  );
}

export const recordingChallenge =
  /^(?:这(?:个|种小事)?你也(?:要)?记(?:录)?|(?:为什么|怎么)(?:连这(?:个|种事)?也|还)(?:要)?记(?:录)?)[？?！!。]*$/u;
export function recentTopic(messages: ChatMessage[]) {
  for (let i = messages.length - 2; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "assistant") {
      const title = /^(?:已添加|已有待办)「([^」\n]+)」/u.exec(m.content)?.[1];
      if (title) return topicOf(title);
    } else if (!recordingChallenge.test(m.content)) {
      return bathroomOnly.test(m.content) ? bathroom : undefined;
    }
  }
}

export function preferenceChange(text: string, messages: ChatMessage[]) {
  if (/如果|假如|要是|举例|比如/u.test(text)) return;
  const correction =
    /^(?:我)?(?:之前|刚才|前面|早就).{0,8}(?:说|讲|要求).{0,8}(?:别|不要|不准|不许)(?:再)?记/u.test(
      text,
    );
  const now = /(?:以后|今后|往后|从现在起)/u;
  const instruction = text.replace(/「[^」]*」|“[^”]*”|"[^"]*"/gu, "");
  if (!now.test(instruction) && !correction) return;
  const neg = /(?:别|不要|不准|不许|不用|不必|禁止)(?:再|自动)?(?:记录|记下|记)/u;
  const allow = /(?:恢复|允许|可以|重新)(?:再|自动)?(?:记录|记下|记)/u;
  const deny = neg.test(text);
  if (!deny && !allow.test(text)) return;
  if (!correction && /[吗么？?]|是不是|能不能/u.test(text)) return;
  const clause = text
    .split(/[，,；;]/u)
    .at(-1)!
    .replace(/[。！？?!]+$/u, "");
  const match = (deny ? neg : allow).exec(clause);
  if (!match) return;
  const after = clause.slice(match.index + match[0].length).replace(/[吗么]$/u, "");
  const before = clause
    .slice(0, match.index)
    .replace(now, "")
    .replace(/^(?:请|把)/u, "");
  const raw = (after || before)
    .replace(/(?:相关的?(?:事|内容)|这(?:个|类|种)(?:小事|事|内容)|了|吧)$/u, "")
    .trim();
  const topic =
    !raw || (correction && !after) || /^(?:这|那|此)(?:类|种|些)/u.test(raw)
      ? recentTopic(messages)
      : topicOf(raw);
  return {
    topic,
    deny,
    cancel:
      /^(?:请|帮我)?(?:取消掉?|删掉|删除)(?:刚才(?:的)?(?:那条|这条)?|这条|那条)?[，,；;]/u.test(
        text,
      ),
    correction,
  };
}
