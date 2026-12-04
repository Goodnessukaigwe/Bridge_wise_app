/**
 * Runs on the phone before anything is sent to a server. It removes balances
 * and hides account, card and phone numbers. The amount, the names, the
 * reference words and the time stay, because they are what the reading needs.
 */

// A currency mark: the letter N only counts on its own, so the n in a word like 'on' is not one.
const CUR = "(?:(?<![A-Za-z])(?:NGN|N|NAIRA)(?![A-Za-z])|₦)";
const AMOUNT = `${CUR}?\\s*[\\d][\\d,]*(?:\\.\\d{1,2})?`;

/** 'Bal: NGN 100,000.00', 'Avail Bal NGN100,000', 'Available balance is ₦5,000', 'Ledger Balance:...' */
const BALANCE = new RegExp(
  `\\b(?:(?:avail(?:able)?|avl|ledger|current|new|closing|total|acct|account)\\.?\\s*)?bal(?:ance)?\\b\\.?\\s*(?:is|of|:|-|=)?\\s*${AMOUNT}(?:\\s*(?:CR|DR))?`,
  "gi",
);

export function maskAlert(raw: string): string {
  let t = raw.normalize("NFKC");
  // 1. Balances go completely.
  t = t.replace(BALANCE, " ");
  // 2. Partly hidden numbers such as 012****789 or ******4567.
  t = t.replace(/[\d*Xx•]*[*•]{2,}[\d*Xx•]*/g, "[number]");
  // 3. Protect real amounts, then hide long digit runs (accounts, cards, phones, sessions).
  const keep: string[] = [];
  t = t.replace(new RegExp(`(?:${CUR}|amt\\.?:?|amount:?)\\s*[\\d][\\d,]*(?:\\.\\d{1,2})?`, "gi"), (m) => {
    keep.push(m);
    return `\u0001${keep.length - 1}\u0001`;
  });
  t = t.replace(/\+?\d[\d\s-]{6,}\d/g, (m) => (m.replace(/\D/g, "").length >= 8 ? "[number]" : m));
  t = t.replace(/\u0001(\d+)\u0001/g, (_, i: string) => keep[Number(i)]);
  return t.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, 1500);
}
