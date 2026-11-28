export const dayParts = ["凌晨", "上午", "中午", "下午", "晚上"] as const;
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
    if (!item.dueDate && clause?.date) item.dueDate = clause.date;
    if (
      item.eventTime &&
      clause &&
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
