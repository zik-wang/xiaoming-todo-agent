import { AsyncLocalStorage } from "node:async_hooks";
import type { TraceEvent } from "../shared/trace.ts";
export const traceScope = new AsyncLocalStorage<(event: TraceEvent) => void>();
export function emitTrace(event: TraceEvent) {
  traceScope.getStore()?.(event);
}
