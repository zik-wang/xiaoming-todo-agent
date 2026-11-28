import { localMinute } from "../shared/task-time.ts";
export const dayParts = ["凌晨", "上午", "中午", "下午", "晚上"] as const;
const numberWord = "(?:\\d+(?:\\.\\d+)?|[零一二两三四五六七八九十百]+)";
const quantity = "半|" + numberWord + "(?:个?半)?";
const unit = "小时|分钟?|刻钟";
const durationPart = "(" + quantity + ")\\s*个?(" + unit + ")";
const durationWord = "(?:" + quantity + ")\\s*个?(?:" + unit + ")";
const fullDuration = "(" + durationWord + "(?:\\s*(?:又|加上|加|零)?\\s*" + durationWord + ")*)";
const fromNow = new RegExp(fullDuration + "(?:以|之)?后", "u");
const moveBy = new RegExp(
  "(推迟|延后|延迟|顺延|往后挪|往后推|往后移|向后推|向后挪|后移|再晚|提前|往前挪)\\s*" +
    fullDuration,
  "u",
);
export function spokenNumber(text: string): number {
  if (/^\d+(?:\.\d+)?$/.test(text)) return Number(text);
  const value = text.replaceAll("两", "二"),
    digits = "零一二三四五六七八九";
  for (const [word, n] of [
    ["百", 100],
    ["十", 10],
  ] as const) {
    if (value.includes(word)) {
      const [a, b] = value.split(word);
      return (a ? spokenNumber(a) : 1) * n + (b ? spokenNumber(b.replace(/^零/u, "") || "零") : 0);
    }
  }
  return [...value].reduce((total, char) => total * 10 + digits.indexOf(char), 0);
}
function durationMinutes(text: string) {
  return Array.from(text.matchAll(new RegExp(durationPart, "gu"))).reduce(
    (sum, [, amount, unit]) => sum + minutes(amount, unit),
    0,
  );
}
function minutes(amount: string, unit: string) {
  const n =
    amount === "半"
      ? 0.5
      : spokenNumber(amount.replace(/个?半$/u, "")) + (amount.endsWith("半") ? 0.5 : 0);
  return Math.round(n * (unit === "小时" ? 60 : unit === "刻钟" ? 15 : 1));
}
export function requestedShift(text: string) {
  const clauses = text.split(/[，,。；;！？?!]/u);
  const moves = clauses
    .filter((c) => !/(?:提醒|通知|不要|不用|先别|不必)/u.test(c))
    .map((c) => moveBy.exec(c))
    .filter((m) => m !== null);
  if (moves.length !== 1) return;
  const [, verb, duration] = moves[0];
  return durationMinutes(duration) * (/前/u.test(verb) ? -1 : 1);
}
export function plusMinutes(base: Date, offset: number) {
  return localMinute(new Date(base.getTime() + offset * 60000));
}

// An answer supplies the old clock time. Only accept a single, affirmative answer.
export function originalClock(answer: string, fallbackPeriod: string) {
  const match =
    /^(?:(?:嗯|好)[，, ]*)?(?:就按|就|从|按|原来是?|原定(?:时间)?是?|本来是?|本来定(?:在|的)?|之前是?)?\s*(今天|明天|后天)?\s*(上午|早上|中午|下午|晚上|凌晨)?\s*(\d{1,2}|[零一二两三四五六七八九十]+)(?:[:：](\d{2})|点(?:钟)?(半|一刻|三刻|[零一二两三四五六七八九十\d]+分?)?)(?:整)?\s*(?:开始算|起算|开始|算起)?[吧啊呀]?(?:[，, ]*按刚才的时长推)?[。！!\s]*$/u.exec(
      answer.trim(),
    );
  if (!match) return;
  const [, day, statedPeriod, hour, colonMinute, fraction] = match;
  let h = spokenNumber(hour);
  const m = colonMinute
    ? Number(colonMinute)
    : fraction === "半"
      ? 30
      : fraction === "一刻"
        ? 15
        : fraction === "三刻"
          ? 45
          : fraction
            ? spokenNumber(fraction.replace(/分$/u, ""))
            : 0;
  const period = statedPeriod || (!colonMinute ? fallbackPeriod : "");
  if (h > 23 || m > 59 || h < 0 || m < 0 || (!colonMinute && h <= 12 && period === "时段未定"))
    return;
  if (h < 12 && (/下午|晚上/u.test(period) || (period === "中午" && h < 6))) h += 12;
  if (h === 12 && period === "凌晨") h = 0;
  return { day, time: String(h).padStart(2, "0") + ":" + String(m).padStart(2, "0") };
}
export type DayPart = (typeof dayParts)[number];

export function periodAt(hour: number): DayPart {
  if (hour < 6) return "凌晨";
  if (hour < 12) return "上午";
  if (hour < 14) return "中午";
  return hour < 18 ? "下午" : "晚上";
}

type Schedule = {
  title: string;
  dueDate?: string;
  dayPart?: DayPart;
  periodEstimated?: boolean;
  eventTime?: string;
};
// A period stays in scope for following errands until the speaker introduces another date or period.
export function bindPeriods(items: Schedule[], source: string, now: Date) {
  let date: string | undefined;
  let period: DayPart | undefined;
  const clauses = source
    .split(
      /[，,、。；;\n]|然后|接着|(?=凌晨|上午|早上|清晨|中午|下午|傍晚|晚上|今晚|今早|明早|明晚)/u,
    )
    .map((text) => {
      const day = /后天|明天|明早|明晚|今天|今晚|今早/u.exec(text)?.[0];
      if (day) {
        date = day === "后天" ? "day_after_tomorrow" : day.startsWith("明") ? "tomorrow" : "today";
        period = undefined;
      } else if (/周[一二三四五六日天]|\d+月\d+日/u.test(text)) {
        date = undefined;
        period = undefined;
      }
      const word = /凌晨|上午|早上|清晨|明早|今早|中午|下午|傍晚|晚上|今晚|明晚/u.exec(text)?.[0];
      if (word)
        period = /早|清晨/u.test(word) ? "上午" : /晚/u.test(word) ? "晚上" : (word as DayPart);
      return { text, date, period };
    });
  for (const item of items) {
    const terms = item.title.match(/[\p{Script=Han}A-Za-z0-9]/gu) ?? [];
    const pairs = terms.slice(1).map((c, i) => terms[i] + c);
    const matches = clauses
      .map((clause) => ({
        clause,
        score: clause.text.includes(item.title)
          ? 1 + pairs.length
          : pairs.filter((p) => clause.text.includes(p)).length,
      }))
      .sort((a, b) => b.score - a.score);
    const clause =
      matches[0]?.score && matches[0].score !== matches[1]?.score ? matches[0].clause : undefined;
    const relative = clause && !/提醒|通知/u.test(clause.text) && fromNow.exec(clause.text);
    if (relative) {
      const [date, time] = plusMinutes(now, durationMinutes(relative[1])).split("T");
      item.dueDate = date;
      item.eventTime = time;
    }
    if (!item.dueDate && clause?.date) item.dueDate = clause.date;
    if (
      item.eventTime &&
      clause &&
      !relative &&
      !/(?:[零〇一二两三四五六七八九十\d]+\s*[点时]|\d[:：]\d|半夜十二点)/u.test(source) &&
      (clause.period || item.dayPart)
    )
      delete item.eventTime;
    if (item.eventTime) {
      delete item.dayPart;
      delete item.periodEstimated;
      continue;
    }
    if (/不定时|时段待定|不设时间|先别定时间/u.test(clause?.text ?? source)) {
      delete item.dayPart;
      delete item.periodEstimated;
      continue;
    }
    const stated =
      clause?.period ??
      (item.dayPart && clauses.some((c) => c.period === item.dayPart) ? item.dayPart : undefined);
    item.dayPart = stated ?? periodAt(new Date(now.getTime() + 3600000).getHours());
    if (stated) delete item.periodEstimated;
    else item.periodEstimated = true;
  }
}
