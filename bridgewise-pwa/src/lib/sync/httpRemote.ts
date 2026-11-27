import type { RemoteRow, SyncRemote } from "@/lib/sync/cloudSync";

/** The server rejected the session (expired, or AUTH_SECRET rotated). */
export class SignedOutError extends Error {
  constructor() {
    super("signed_out");
    this.name = "SignedOutError";
  }
}

async function post<T>(path: string, token: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status === 401) throw new SignedOutError();
  if (!res.ok) throw new Error(`${path} ${res.status}`);
  return (await res.json()) as T;
}

/** The app's own /api/sync routes. The browser never talks to the database directly. */
export function httpRemote(token: string, accountId: string): SyncRemote {
  return {
    userId: accountId,
    async upsert(rows: RemoteRow[]) {
      await post("/api/sync/push", token, { rows });
    },
    async pullSince(since, limit) {
      const out = await post<{ rows: RemoteRow[] }>("/api/sync/pull", token, { since, limit });
      return out.rows ?? [];
    },
  };
}
