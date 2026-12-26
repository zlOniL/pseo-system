import { AsyncLocalStorage } from 'node:async_hooks';

export const queuedContent = new AsyncLocalStorage<{
  jobId: string;
  claimToken: string;
  signal: AbortSignal;
}>();
