const periods: Record<string, string[]> = {
  凌晨: ["01:00", "03:00", "05:00"],
  上午: ["08:00", "09:00", "10:00"],
  中午: ["12:00", "12:30", "13:00"],
  下午: ["14:00", "15:00", "16:00"],
  晚上: ["19:00", "20:00", "21:00"],
  时段未定: ["09:00", "14:00", "19:00"],
};

export function shiftQuestion(
  title: string,
  date: string,
  period: string | undefined,
  offset: number,
  ref: string,
) {
  return `「${title}」原定几点？清单里记的是 ${date} ${period ?? "时段未定"}。选一个原定时间或直接输入，我会从那里${offset < 0 ? "提前" : "顺延"} ${Math.abs(offset)} 分钟。 〔${ref}〕`;
}

export function readShiftQuestion(text: string) {
  const match =
    /^「(.+)」原定几点？清单里记的是 (\d{4}-\d{2}-\d{2}) (凌晨|上午|中午|下午|晚上|时段未定)。选一个原定时间或直接输入，我会从那里(提前|顺延) (\d+) 分钟。 〔([a-f0-9]{12})〕$/u.exec(
      text,
    );
  if (!match) return;
  const [, title, date, period, direction, minutes, ref] = match;
  return {
    title,
    date,
    period,
    ref,
    offset: Number(minutes) * (direction === "提前" ? -1 : 1),
    choices: periods[period],
  };
}
