interface TimeFields {
  dueDate?: string;
  dayPart?: string;
  periodEstimated?: boolean;
  timeRecordedAt?: string;
  eventTime?: string;
  spanDays?: number;
}

export function localMinute(date: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    date.getFullYear() +
    "-" +
    pad(date.getMonth() + 1) +
    "-" +
    pad(date.getDate()) +
    "T" +
    pad(date.getHours()) +
    ":" +
    pad(date.getMinutes())
  );
}

const ranges: Record<string, [number, number]> = {
  凌晨: [0, 6],
  上午: [6, 12],
  中午: [12, 14],
  下午: [14, 18],
  晚上: [18, 24],
};

export function estimatedStart(task: TimeFields) {
  if (!task.periodEstimated || !task.timeRecordedAt) return;
  const next = new Date(new Date(task.timeRecordedAt).getTime() + 3600000);
  const wall = localMinute(next);
  if (!task.dueDate) return wall;
  if (task.dueDate === task.timeRecordedAt.slice(0, 10) && wall.slice(0, 10) > task.dueDate)
    return task.dueDate + "T23:59";
  return task.dueDate + wall.slice(10);
}

export function taskTimeLabel(task: TimeFields) {
  if (task.eventTime) return task.eventTime;
  if (!task.dayPart) return "";
  if (!task.periodEstimated) return task.dayPart;
  const start = estimatedStart(task);
  if (!start) return task.dayPart + "，估算，原记录未保存钟点";
  return "预计时间 " + start.replace("T", " ") + " · 系统估算";
}

function duration(ms: number) {
  const seconds = Math.ceil(Math.abs(ms) / 1000);
  if (seconds < 60) return seconds + "秒";
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return minutes + "分钟";
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return Math.floor(hours / 24) + "天" + (hours % 24 ? (hours % 24) + "小时" : "");
  return hours + "小时" + (minutes % 60 ? (minutes % 60) + "分钟" : "");
}

export function remainingTime(task: TimeFields, now: number) {
  const date = task.dueDate ?? task.timeRecordedAt?.slice(0, 10);
  const moment = task.eventTime && date ? date + "T" + task.eventTime : estimatedStart(task);
  if (moment) {
    const delta = new Date(moment).getTime() - now;
    if (Math.abs(delta) < 1000) return task.periodEstimated ? "已到预计时间" : "已到安排时间";
    return delta > 0 ? "还有" + duration(delta) : "已过" + duration(-delta);
  }
  if (!date) return "";
  const day = new Date(date + "T00:00");
  const range = task.dayPart && ranges[task.dayPart];
  if (range && !task.periodEstimated) {
    const start = new Date(day),
      end = new Date(day);
    start.setHours(range[0]);
    end.setHours(range[1]);
    if (now < start.getTime())
      return "距" + task.dayPart + "还有" + duration(start.getTime() - now);
    if (now < end.getTime()) return "已到" + task.dayPart;
    return task.dayPart + "时段已过";
  }
  if (!task.dueDate) return "";
  day.setDate(day.getDate() + 1 + (task.spanDays ?? 0));
  const delta = day.getTime() - now;
  return delta > 0 ? "距截止还有" + duration(delta) : "已逾期" + duration(-delta);
}
