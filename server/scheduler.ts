import type { TaskStore } from "./task-store.ts";
import { localDate } from "./task-harness.ts";

// A rule belongs to one task. Local calendar days retain their wall time across DST.
export function tickSchedule(store: TaskStore, now = new Date()) {
  store.transaction((draft) => {
    for (const task of draft.list()) {
      if (task.done || !task.dueDate) continue;
      const base = new Date(task.dueDate + "T00:00:00");
      const span = task.spanDays ?? 0;
      if (task.autoExpire && localDate(now) > localDate(base, span)) {
        draft.remove(task.id);
        continue;
      }
      const time = task.remindAt || (task.leadMinutes != null && task.eventTime);
      if (!time) continue;
      const [hours, minutes] = time.split(":").map(Number);
      for (let day = 0; day <= span; day++) {
        const alarm = new Date(base);
        alarm.setDate(alarm.getDate() + day);
        alarm.setHours(hours, minutes, 0, 0);
        if (!task.remindAt) alarm.setMinutes(alarm.getMinutes() - (task.leadMinutes ?? 0));
        if (localDate(alarm) !== localDate(now) || alarm > now) continue;
        const stamp = alarm.toISOString();
        if (task.firedAt !== stamp) draft.update(task.id, { firedAt: stamp });
      }
    }
  });
}
