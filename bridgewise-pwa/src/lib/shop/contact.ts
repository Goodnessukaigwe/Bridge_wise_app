/**
 * A simple flag on the buyer's device: 'this person tapped the WhatsApp button for this shop'.
 *
 * It is a safety PROMPT, not proof. We cannot know whether the buyer really
 * wrote to the shop, whether the shop answered, or what was said. The flag only
 * means the button was tapped at least once on this device, and it is used to
 * show the 'I have contacted the shop' step. Never present it as proof.
 */
const key = (slug: string) => `onrecord_contacted_${slug.slice(0, 64)}`;

type Reader = { getItem(k: string): string | null };
type Writer = { setItem(k: string, v: string): void };

export function hasTappedWhatsApp(storage: Reader | null | undefined, slug: string): boolean {
  try {
    return storage?.getItem(key(slug)) === "1";
  } catch {
    return false;
  }
}

export function markTappedWhatsApp(storage: Writer | null | undefined, slug: string): void {
  try {
    storage?.setItem(key(slug), "1");
  } catch {
    /* private mode: the step shows again only for this visit */
  }
}
