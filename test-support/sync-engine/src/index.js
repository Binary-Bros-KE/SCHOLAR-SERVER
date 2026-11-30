import { SYNC_INTERVAL_MS } from '../../contracts/index.js';
export { createHttpTransport, SyncHttpError } from './transport.js';
export { createSyncClient } from './client.js';
export { createCloudAccount } from './account.js';
export { createOfflineAccess, verifyOfflineGrant } from './offline-access.js';

/** One in-flight attempt; failed attempts leave the scheduler alive. */
export function createSyncScheduler({ sync, intervalMs = SYNC_INTERVAL_MS, random = Math.random }) {
  if (typeof sync !== 'function') throw new TypeError('sync must be a function');
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) throw new RangeError('Invalid sync interval');
  let timer;
  let running = false;
  let controller;
  let inflight;
  let failures = 0;
  let retryAt = 0;
  let status = { state: 'not-configured', lastAttemptAt: null, lastSuccessAt: null };

  async function attempt(force = true) {
    if (running) return;
    if (!force && Date.now() < retryAt) return;
    running = true;
    controller = new AbortController();
    status = { ...status, state: 'syncing', lastAttemptAt: new Date().toISOString() };
    try {
      const result = await sync(controller.signal);
      if (!['synced', 'not-configured', 'pending', 'conflicts', 'auth-required'].includes(result?.state)) {
        throw new Error('Unsupported sync outcome');
      }
      status = {
        ...status,
        state: result.state,
        lastSuccessAt: result.state === 'synced' ? new Date().toISOString() : status.lastSuccessAt,
      };
      failures = 0;
      retryAt = 0;
      status = { ...status, nextAttemptAt: null };
    } catch {
      if (!controller.signal.aborted) {
        failures++;
        retryAt = Date.now() + Math.min(300_000, intervalMs * 2 ** Math.min(failures - 1, 8)) + Math.floor(random() * intervalMs * 0.2);
        status = { ...status, state: 'retry-pending', nextAttemptAt: new Date(retryAt).toISOString() };
      } else status = { ...status, state: 'stopped' };
    } finally {
      running = false;
    }
  }

  function runOnce(force = true) {
    if (running) return inflight;
    inflight = attempt(force);
    return inflight;
  }

  return {
    runOnce,
    start() {
      if (timer) return;
      void runOnce();
      timer = setInterval(() => void runOnce(false), intervalMs);
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
      controller?.abort();
    },
    waitForIdle: () => inflight ?? Promise.resolve(),
    getStatus: () => ({ ...status }),
  };
}
