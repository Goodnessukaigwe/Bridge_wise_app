/**
 * Phones sometimes cancel a database save without saying why (the browser
 * reports a bare 'Transaction aborted'). A cancelled save wrote nothing, so
 * trying again is safe: every save here is all or nothing.
 */
type DbErrorLike = { name?: string; message?: string; inner?: { name?: string; message?: string } | null };

function isAbort(e: unknown): boolean {
  const err = e as DbErrorLike;
  return err?.name === "AbortError" || /transaction aborted/i.test(err?.message ?? "");
}

export async function retryOnAbort<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i += 1) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (!isAbort(e) || i === tries - 1) throw e;
      await new Promise((r) => setTimeout(r, 150 * (i + 1)));
    }
  }
  throw last;
}

/** Words for the vendor, with the real cause when the browser gave one. */
export function describeDbError(e: unknown, fallback: string): string {
  const err = e as DbErrorLike;
  if (isAbort(e)) {
    const cause = err.inner?.name || err.inner?.message;
    if (cause === "QuotaExceededError") {
      return "Your phone is out of storage space. Free some space, then try again.";
    }
    return `Your phone could not save that just now${cause ? ` (${cause})` : ""}. Nothing was changed. Please try again.`;
  }
  return err instanceof Error && err.message ? err.message : fallback;
}
