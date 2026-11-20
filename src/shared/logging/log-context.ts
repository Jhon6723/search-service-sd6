import { AsyncLocalStorage } from 'node:async_hooks';

export interface LogContext {
  correlationId?: string;
  jobId?: string;
}

const storage = new AsyncLocalStorage<LogContext>();

export function runWithLogContext<T>(
  context: LogContext,
  callback: () => T,
): T {
  const current = storage.getStore();
  return storage.run({ ...current, ...context }, callback);
}

export function getLogContext(): LogContext | undefined {
  return storage.getStore();
}

export function updateLogContext(patch: LogContext): void {
  const current = storage.getStore();

  if (current !== undefined) {
    Object.assign(current, patch);
  }
}
