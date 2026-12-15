"use client";

import { Copy, Share2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Qr } from "@/components/shop/Qr";
import { Hint, Sheet } from "@/components/ui/Sheet";
import { Panel } from "@/components/ui/Panel";
import { useAuth } from "@/components/auth/AuthGate";
import { loadBusiness, saveBusiness } from "@/lib/business";
import { useAllSkus } from "@/lib/db/hooks";
import { setHiddenOnLink } from "@/lib/db/products";
import {
  SHOP_EVENT,
  currentShopData,
  fetchShopStatus,
  loadShopLocal,
  publishShop,
  chooseShopName,
  rotateShopLink,
  saveShopLocal,
  shopUrl,
  type ShopLocal,
} from "@/lib/shop/client";
import { groupProducts, isCounted, isMenu } from "@/lib/stock/model";
import { normalisePhone } from "@/lib/whatsapp";

function ago(ms: number | null): string {
  if (!ms) return "Not yet";
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return "Just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  return new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`relative h-8 w-14 shrink-0 rounded-full transition-colors disabled:opacity-50 ${on ? "bg-[#0B4D35]" : "bg-[#C9D6CF]"}`}
    >
      <span className={`absolute top-1 size-6 rounded-full bg-white shadow transition-all ${on ? "left-7" : "left-1"}`} />
    </button>
  );
}

/** Share my shop link: the switch, the link, the QR code, what is listed, and what has arrived. */
export function ShopLinkScreen({ onClose }: { onClose: () => void }) {
  const auth = useAuth();
  const skus = useAllSkus();
  const [local, setLocal] = useState<ShopLocal>(() => loadShopLocal());
  const [wa, setWa] = useState(() => loadBusiness()?.phone ?? "");
  const [askWa, setAskWa] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmNew, setConfirmNew] = useState(false);
  const [changed, setChanged] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [nameNote, setNameNote] = useState<string | null>(null);
  const online = typeof navigator === "undefined" ? true : navigator.onLine;

  const refresh = useCallback(() => setLocal(loadShopLocal()), []);
  useEffect(() => {
    window.addEventListener(SHOP_EVENT, refresh);
    void fetchShopStatus().then((s) => s && setLocal(s));
    return () => window.removeEventListener(SHOP_EVENT, refresh);
  }, [refresh]);

  // Is what the buyer sees out of date?
  useEffect(() => {
    let live = true;
    void currentShopData().then((d) => live && setChanged(!!local.enabled && d.fp !== local.publishedFp));
    return () => {
      live = false;
    };
  }, [local, skus]);

  const groups = useMemo(() => groupProducts(skus ?? []), [skus]);
  const url = local.slug ? shopUrl(local.slug) : null;

  async function turn(on: boolean) {
    if (busy) return;
    setNote(null);
    if (on) {
      const n = normalisePhone(wa);
      if (!n) {
        setAskWa(true);
        return;
      }
      const b = loadBusiness();
      if ((b?.phone ?? "") !== wa.trim()) saveBusiness({ name: b?.name ?? "", phone: wa.trim(), logo: b?.logo, logoW: b?.logoW, logoH: b?.logoH });
    }
    setBusy(true);
    const r = await publishShop(on);
    setBusy(false);
    if (!r.ok) {
      setNote(
        r.code === "offline"
          ? "You are offline. Connect to the internet to change your link."
          : r.code === "whatsapp_needed"
            ? "Add your WhatsApp number first."
            : r.code === "auth"
              ? "Please log in again."
              : "We could not do that just now. Please try again.",
      );
      return;
    }
    setAskWa(false);
    setLocal(loadShopLocal());
  }

  async function share() {
    if (!url) return;
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: "Order from my shop", text: "Pick what you want and send your order here:", url });
        return;
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
    }
    await copy();
  }
  async function copy() {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setNote("Link copied. You can paste it into WhatsApp.");
    } catch {
      setNote("Your phone would not copy it. Press and hold the link to copy it.");
    }
  }

  const hiddenKeys = new Set(groups.filter((g) => g.items.every((s) => s.hide_on_link)).map((g) => g.key));

  return (
    <Panel title="Shop link" backLabel="Back" onClose={onClose}>
      <div className="flex flex-col gap-4">
        <section className="card flex items-center gap-3 p-4">
          <div className="min-w-0 flex-1">
            <h3 className="text-[16px] font-extrabold text-[#0F1A14]">Take orders from my link</h3>
            <p className="text-[13.5px] text-[#556259]">Buyers pick items and send an order. It arrives here as a {"'Not paid yet'"} order.</p>
          </div>
          <Switch on={local.enabled} onChange={(v) => void turn(v)} label="Take orders from my link" disabled={busy || !auth.account} />
        </section>

        {askWa || (!local.enabled && !loadBusiness()?.phone) ? (
          <section className="card p-4">
            <label htmlFor="shop-wa" className="label">
              Your WhatsApp number
            </label>
            <input id="shop-wa" value={wa} onChange={(e) => setWa(e.target.value)} inputMode="tel" autoComplete="tel" placeholder="0803 123 4567" className="field mt-1" />
            <p className="hint mt-1">Buyers will tap a button to message this number. It is the only thing we need.</p>
          </section>
        ) : null}

        {note ? <Hint>{note}</Hint> : null}
        {!online ? <Hint>You are offline. Your link still works for buyers, but changes wait until you are online.</Hint> : null}

        {local.enabled && url ? (
          <>
            <section className="card flex flex-col items-center gap-3 p-4">
              <p className="w-full break-all rounded-xl bg-[#F3F6F4] px-3 py-2 text-center text-[13px] font-semibold text-[#2F3D35]">{url}</p>
              <div className="grid w-full grid-cols-2 gap-2">
                <button type="button" onClick={() => void share()} className="btn btn-primary !min-h-12">
                  <Share2 className="size-4" aria-hidden />
                  Share
                </button>
                <button type="button" onClick={() => void copy()} className="btn btn-quiet !min-h-12">
                  <Copy className="size-4" aria-hidden />
                  Copy
                </button>
              </div>
              <Qr text={url} size={188} />
              <p className="text-center text-[13px] text-[#556259]">Show this at your stall so people can scan it.</p>
              <div className="w-full border-t border-[#EEF3F0] pt-3">
                <label htmlFor="shop-name" className="label">
                  Choose your own link name
                </label>
                <div className="mt-1 flex items-center gap-2">
                  <span className="shrink-0 text-[13px] font-semibold text-[#556259]">{window.location.host}/</span>
                  <input
                    id="shop-name"
                    value={nameDraft}
                    onChange={(e) => {
                      setNameDraft(e.target.value);
                      setNameNote(null);
                    }}
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder={local.slug && local.slug.length < 31 ? local.slug : "goodyshop"}
                    className="field min-w-0 flex-1"
                  />
                </div>
                <p className="hint mt-1">3 to 30 letters, numbers or dashes. Your old link will stop working.</p>
                {nameNote ? (
                  <p role="status" className="mt-1 text-[13.5px] font-bold text-[#B93A3A]">
                    {nameNote}
                  </p>
                ) : null}
                <button
                  type="button"
                  disabled={busy || nameDraft.trim().length === 0}
                  onClick={async () => {
                    setBusy(true);
                    const r = await chooseShopName(nameDraft);
                    setBusy(false);
                    if (r === "ok") {
                      setNameDraft("");
                      setNameNote(null);
                      setNote("Done. Your new link is ready to share.");
                      setLocal(loadShopLocal());
                    } else {
                      setNameNote(
                        r === "taken"
                          ? "That name is already taken. Please choose another name."
                          : r === "reserved"
                            ? "You cannot use that name. Please choose another name."
                            : r === "bad_name"
                              ? "Use 3 to 30 letters, numbers or dashes, with no spaces."
                              : "We could not save that name. Check your internet and try again.",
                      );
                    }
                  }}
                  className="btn btn-primary mt-2 w-full !min-h-12 disabled:opacity-60"
                >
                  Use this name
                </button>
              </div>
              <button type="button" onClick={() => setConfirmNew(true)} className="min-h-11 text-[14px] font-bold text-[#B93A3A] underline underline-offset-2">
                Make a new link
              </button>
            </section>

            <section className="card flex items-center justify-between gap-3 p-4">
              <div>
                <p className="text-[13px] font-semibold text-[#556259]">Orders from your link</p>
                <p className="amount text-[22px] font-extrabold text-[#0F1A14]">{local.orderCount}</p>
              </div>
              <div className="text-right">
                <p className="text-[13px] font-semibold text-[#556259]">Last updated</p>
                <p className="text-[14px] font-bold text-[#0F1A14]">{ago(local.publishedAt)}</p>
              </div>
            </section>

            {changed ? (
              <div className="rounded-2xl bg-[#FFF1D9] p-4 text-[#7A4300]" role="status">
                <p className="text-[14px] font-bold">Your link has not got your latest changes yet.</p>
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    const r = await publishShop();
                    setBusy(false);
                    setNote(r.ok ? "Updated. Your link now shows your latest list." : "We could not update it. Check your internet and try again.");
                    setLocal(loadShopLocal());
                  }}
                  className="mt-2 min-h-11 rounded-xl bg-[#7A4300] px-4 text-[14px] font-extrabold text-white disabled:opacity-60"
                >
                  Update now
                </button>
              </div>
            ) : (
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    const r = await publishShop();
                    setBusy(false);
                    setNote(r.ok ? "Updated." : "We could not update it. Check your internet and try again.");
                    setLocal(loadShopLocal());
                  }}
                  className="min-h-11 text-[14px] font-bold text-[#11674A]"
                >
                  Update now
                </button>
              </div>
            )}

            <section>
              <h3 className="mb-1 px-1 text-[15px] font-extrabold text-[#0F1A14]">What buyers can pick</h3>
              {groups.length === 0 ? (
                <p className="card px-4 py-5 text-[14px] text-[#556259]">Add products in Stock and they will show here.</p>
              ) : (
                <ul className="card divide-y divide-[#EEF3F0] px-4">
                  {groups.map((g) => {
                    const hidden = hiddenKeys.has(g.key);
                    const out = g.kind === "counted" && g.items.every((s) => isCounted(s) && s.stock_qty <= 0);
                    const hasNoPrice = g.items.every((s) => s.unit_selling_price == null);
                    return (
                      <li key={g.key} className="flex min-h-14 items-center gap-3 py-2">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[15px] font-bold text-[#0F1A14]">{g.name}</p>
                          <p className="truncate text-[12.5px] text-[#556259]">
                            {hidden
                              ? "Not on your link"
                              : out
                                ? "Shows as 'Sold out'"
                                : hasNoPrice
                                  ? "Shows 'Ask for price'"
                                  : g.hasTypes
                                    ? `${g.items.length} types`
                                    : isMenu(g.items[0])
                                      ? "Menu item, always available"
                                      : "Available"}
                          </p>
                        </div>
                        <Switch on={!hidden} onChange={(v) => void setHiddenOnLink([g.key], !v)} label={`Show ${g.name} on my link`} />
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section className="card flex items-center gap-3 p-4">
              <div className="min-w-0 flex-1">
                <h3 className="text-[15px] font-extrabold text-[#0F1A14]">Email me about new orders</h3>
                <p className="text-[13px] text-[#556259]">One email for a batch of orders, at most one every 10 minutes.</p>
              </div>
              <Switch
                on={local.emailBackup}
                onChange={async (v) => {
                  const r = await publishShop(undefined, { email_backup: v });
                  if (!r.ok) setNote("We could not change that. Check your internet and try again.");
                  setLocal(loadShopLocal());
                }}
                label="Email me about new orders"
              />
            </section>
          </>
        ) : null}
      </div>

      {confirmNew ? (
        <Sheet title="Make a new link?" onClose={() => setConfirmNew(false)} z={70}>
          <div className="flex flex-col gap-3">
            <p className="text-[16px] leading-relaxed text-[#0F1A14]">Your old link will stop working at once. Anyone who has it will see {"'This link is not available'"}. Share the new one instead.</p>
            <button
              type="button"
              onClick={async () => {
                const ok = await rotateShopLink();
                setConfirmNew(false);
                setNote(ok ? "Done. Your new link is ready to share." : "We could not make a new link. Check your internet and try again.");
                setLocal(loadShopLocal());
                if (ok) saveShopLocal({ orderCount: loadShopLocal().orderCount });
              }}
              className="btn btn-danger min-h-[54px]"
            >
              Make a new link
            </button>
            <button type="button" onClick={() => setConfirmNew(false)} className="btn btn-quiet">
              Keep my old link
            </button>
          </div>
        </Sheet>
      ) : null}
    </Panel>
  );
}
