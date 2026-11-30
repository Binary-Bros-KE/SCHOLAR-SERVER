import { validateServerOrigin } from "../../contracts/index.js";

export class SyncHttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export function createHttpTransport({
  serverOrigin,
  accessToken,
  deviceId,
  deviceToken,
  workspace,
  fetchImpl = fetch,
  timeoutMs = 10_000,
  signal: defaultSignal,
}) {
  serverOrigin = validateServerOrigin(serverOrigin);
  return {
    async request(path, { method = "GET", body, signal = defaultSignal } = {}) {
      const combined = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs);
      const response = await fetchImpl(`${serverOrigin}${path}`, {
        method,
        redirect: "error",
        signal: combined,
        headers: {
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          ...(deviceToken
            ? {
                "X-Scholar-Device-Id": deviceId,
                "X-Scholar-Device-Token": deviceToken,
              }
            : {}),
          ...(workspace ? { "X-Scholar-Workspace": workspace } : {}),
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (response.status === 204) return null;
      if (!response.body) throw new Error("EMPTY_SYNC_RESPONSE");
      const reader = response.body.getReader();
      const chunks = [];
      let length = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > 1_048_576) {
            await reader.cancel();
            throw new Error("SYNC_RESPONSE_TOO_LARGE");
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      const buffer = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        buffer.set(chunk, offset);
        offset += chunk.byteLength;
      }
      let data;
      try {
        data = JSON.parse(new TextDecoder().decode(buffer));
      } catch {
        throw new Error("INVALID_SERVER_JSON");
      }
      if (!response.ok)
        throw new SyncHttpError(
          response.status,
          typeof data?.error === "string" ? data.error : "HTTP_ERROR",
        );
      return data;
    },
  };
}
