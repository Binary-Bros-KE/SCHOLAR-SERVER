export function createSyncClient({ store, transport, schoolId, maxPush = 25, maxPullPages = 5, pageSize = 100 }) {
  if (store.getIdentity().schoolId !== schoolId) throw new Error('SYNC_SCHOOL_MISMATCH');
  let active = false;
  return {
    async sync(signal) {
      if (active) throw new Error('SYNC_ALREADY_RUNNING');
      active = true;
      try {
        for (let index = 0; index < maxPush; index++) {
          signal?.throwIfAborted();
          const change = store.prepareNextChange();
          if (!change) break;
          const response = await transport.request(`/v1/schools/${schoolId}/sync/push`, {
            method: 'POST', body: { protocolVersion: 1, change }, signal,
          });
          if (response?.operationId !== change.operationId) throw new Error('UNEXPECTED_ACKNOWLEDGEMENT');
          store.applyPushResponse(response);
        }
        let hasMore = true;
        let authorization;
        for (let page = 0; page < maxPullPages; page++) {
          signal?.throwIfAborted();
          const cursor = store.getSyncState().cursor;
          const result = await transport.request(`/v1/schools/${schoolId}/sync/pull?after=${cursor}&limit=${pageSize}`, { signal });
          store.applyPullPage(result);
          hasMore = result.hasMore;
          authorization = result.authorization;
          if (!hasMore) break;
        }
        const status = store.getSyncState();
        const state = status.conflicts ? 'conflicts' : status.pending || hasMore ? 'pending' : 'synced';
        if (state === 'synced') store.markSyncSuccess();
        return { state, pending: status.pending, conflicts: status.conflicts, hasMore, authorization };
      } catch (error) {
        if (error.status === 401 || error.status === 403) return { state: 'auth-required', code: error.code };
        throw error;
      } finally { active = false; }
    },
  };
}
