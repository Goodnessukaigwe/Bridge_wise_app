/**
 * This phone's id: a random UUID kept in localStorage. Not synced. Used to
 * tag which phone made a change and to tell apart two phones that created the
 * same order number.
 */
const KEY = "onrecord_device";
let memo: string | null = null;

export function deviceId(): string {
  if (memo) return memo;
  try {
    let id = window.localStorage.getItem(KEY);
    if (!id) {
      id = crypto.randomUUID();
      window.localStorage.setItem(KEY, id);
    }
    memo = id;
  } catch {
    memo = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : "device-unknown";
  }
  return memo;
}

/** Tests only: act as a given phone. */
export function setDeviceIdForTests(id: string | null) {
  memo = id;
}
