/** Nigerian banks and common wallets, for the searchable list. `alias` words also help read bank alerts. */
export type Bank = { name: string; alias?: string[]; wallet?: boolean };

export const OTHER_BANK = "Other";

export const BANKS: Bank[] = [
  { name: "Access Bank", alias: ["access", "diamond"] },
  { name: "Carbon", wallet: true },
  { name: "Citibank Nigeria", alias: ["citi"] },
  { name: "Ecobank", alias: ["eco"] },
  { name: "FairMoney", wallet: true },
  { name: "Fidelity Bank", alias: ["fidelity"] },
  { name: "First Bank", alias: ["firstbank", "fbn", "first bank of nigeria"] },
  { name: "FCMB", alias: ["first city monument"] },
  { name: "Globus Bank", alias: ["globus"] },
  { name: "GTBank", alias: ["gtb", "gt bank", "gtco", "guaranty trust", "guaranty trust bank", "gtbank"] },
  { name: "Heritage Bank", alias: ["heritage"] },
  { name: "Keystone Bank", alias: ["keystone"] },
  { name: "Kuda", alias: ["kuda mfb", "kuda bank"], wallet: true },
  { name: "Moniepoint", alias: ["monie point", "moniepoint mfb"], wallet: true },
  { name: "OPay", alias: ["opay", "o pay", "paycom"], wallet: true },
  { name: "PalmPay", alias: ["palmpay", "palm pay"], wallet: true },
  { name: "Paga", wallet: true },
  { name: "Polaris Bank", alias: ["polaris"] },
  { name: "Providus Bank", alias: ["providus"] },
  { name: "Rubies", alias: ["rubies mfb", "rubies bank"] },
  { name: "Sparkle", wallet: true },
  { name: "Stanbic IBTC", alias: ["stanbic", "ibtc"] },
  { name: "Standard Chartered", alias: ["stanchart", "standard chartered bank"] },
  { name: "Sterling Bank", alias: ["sterling"] },
  { name: "SunTrust Bank", alias: ["suntrust"] },
  { name: "TAJBank", alias: ["taj"] },
  { name: "Titan Trust Bank", alias: ["titan"] },
  { name: "UBA", alias: ["united bank for africa", "uba"] },
  { name: "Union Bank", alias: ["union"] },
  { name: "Unity Bank", alias: ["unity"] },
  { name: "VFD Microfinance", alias: ["vfd", "v bank"] },
  { name: "Wema Bank", alias: ["wema", "alat"] },
  { name: "Zenith Bank", alias: ["zenith"] },
];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();

/** Banks that match what was typed. An empty search lists them all. */
export function searchBanks(query: string): Bank[] {
  const q = norm(query);
  if (!q) return BANKS;
  return BANKS.filter((b) => norm(b.name).includes(q) || (b.alias ?? []).some((a) => norm(a).includes(q)));
}

/** The bank a free piece of text names (from an alert), or null. */
export function bankInText(text: string): string | null {
  const t = ` ${norm(text)} `;
  for (const b of BANKS) {
    const words = [b.name, ...(b.alias ?? [])].map(norm).filter((w) => w.length >= 3);
    if (words.some((w) => t.includes(` ${w} `))) return b.name;
  }
  return null;
}
