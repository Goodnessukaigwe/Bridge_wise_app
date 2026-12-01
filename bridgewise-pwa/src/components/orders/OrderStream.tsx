"use client";

import { Check, Plus, Share2, X } from "lucide-react";
import { EmptyState, InboxArt } from "@/components/ui/Illustrations";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { isWalkInName } from "@/lib/ai/identity";
import { attachCustomerToWalkInOrder, saveCustomerPhone, setCustomerPhone } from "@/lib/db/customers";
import { CustomerSearch } from "@/components/customers/CustomerSearch";
import { formatPhoneDisplay } from "@/lib/whatsapp";
import { buildCustomerIndex, findCustomerIn } from "@/lib/db/customerMatch";
import { customerId } from "@/lib/db/dexie";
import {
  cancelOrArchiveOrder,
  commitConfirmedOrder,
  createPendingOrder,
  deleteOrders,
  expireStalePendingOrders,
  PENDING_TTL_MS,
  processReturn,
  type CommitOrderResult,
  type ReturnOrderResult,
} from "@/lib/db/transactions";
import { useCustomers, useOrders, useSkus } from "@/lib/db/hooks";
import { ReceiptSheet } from "@/components/orders/ReceiptSheet";
import { PhoneField } from "@/components/ui/PhoneField";
import { normalisePhone } from "@/lib/whatsapp";
import type {
  CaptureMethod,
  Customer,
  Order,
  OrderLine,
  Sku,
} from "@/types/bridgewise";

const SHOE_SKU = "Black_Shoes_Size42";
const CAKE_SKU = "Red_Velvet_Cake_8in";
const isDev = process.env.NODE_ENV !== "production";

const fieldClass = "field";

function formatNaira(amount: number) {
  return `₦${amount.toLocaleString("en-NG")}`;
}

function formatLines(items: OrderLine[]): string {
  return items
    .map((line) => `${line.quantity}× ${line.product_name}`)
    .join(", ");
}

function orderGross(items: OrderLine[]): number {
  return items.reduce(
    (sum, line) => sum + line.unit_selling_price * line.quantity,
    0,
  );
}

function newestFirst(orders: Order[]): Order[] {
  return [...orders].sort((a, b) => {
    if (a.date_key !== b.date_key) return b.date_key.localeCompare(a.date_key);
    return b.seq - a.seq;
  });
}

function isInboxVisible(order: Order): boolean {
  return order.status !== "CANCELLED" && order.status !== "EXPIRED";
}

function parsePositiveInt(raw: string): number {
  const trimmed = raw.trim();
  if (trimmed === "") return NaN;
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return NaN;
  return Math.trunc(value);
}

function productNameFor(id: string | undefined, skus: Sku[]): string {
  if (!id) return "";
  return skus.find((s) => s.sku_id === id)?.display_name ?? "";
}

function orderLabel(order: Pick<Order, "seq" | "date_key">): string {
  return `Order ${order.seq}, ${formatDateKey(order.date_key)}`;
}

function formatCommitError(
  result: CommitOrderResult,
  skus: Sku[],
): string | null {
  if (result.outcome !== "aborted") return null;
  if (result.reason === "empty_items") {
    return "We could not find a product in this chat yet. Pick one before you mark it as sold.";
  }
  const name = productNameFor(result.sku_id, skus);
  const forName = name ? ` for ${name}` : "";
  if (result.reason === "out_of_stock") {
    return `Not enough in stock${forName}. Nothing was changed. Add new stock first.`;
  }
  return `We could not find that product${name ? ` (${name})` : ""}. Nothing was changed.`;
}

function captureLabel(method: CaptureMethod): string {
  switch (method) {
    case "clipboard":
      return "Pasted in";
    case "whatsapp_share_sheet":
      return "Shared from WhatsApp";
    case "manual":
      return "Typed in";
  }
}

function orderNeedsRestock(order: Order, skus: Sku[]): boolean {
  if (order.items.length === 0) return false;
  const byId = new Map(skus.map((sku) => [sku.sku_id, sku]));
  const needed = new Map<string, number>();
  for (const line of order.items) {
    needed.set(
      line.product_id,
      (needed.get(line.product_id) ?? 0) + line.quantity,
    );
  }
  for (const [skuId, quantity] of needed) {
    const sku = byId.get(skuId);
    if (!sku || sku.stock_qty <= 0 || sku.stock_qty < quantity) return true;
  }
  return false;
}

function formatReturnError(
  result: ReturnOrderResult,
  skus: Sku[],
): string | null {
  if (result.outcome !== "aborted") return null;
  const name = productNameFor(result.sku_id, skus);
  return `We cannot log this return because the product${name ? ` (${name})` : ""} is no longer in your Stock Room.`;
}

function intentLabel(order: Order): string {
  if (
    order.intent_classification === "HIGH_PURCHASE_INTENT" ||
    order.suggested_status === "READY_TO_CONFIRM"
  ) {
    return "Ready to buy";
  }
  return "Just asking";
}

function hasPaymentSignal(order: Order): boolean {
  return (
    order.payment_signal_detected === true ||
    order.suggested_status === "READY_TO_CONFIRM" ||
    order.intent_classification === "HIGH_PURCHASE_INTENT"
  );
}

function confirmCtaLabel(order: Order): string {
  return hasPaymentSignal(order)
    ? "Mark as sold and update stock"
    : "Mark as sold";
}

function formatDateKey(dateKey: string): string {
  const parts = dateKey.split("-").map(Number);
  const d = new Date(parts[0] ?? 2000, (parts[1] ?? 1) - 1, parts[2] ?? 1);
  return d.toLocaleDateString("en-NG", { month: "short", day: "numeric" });
}

function recentCustomers(customers: Customer[], orders: Order[]): Customer[] {
  const rank = new Map<string, number>();
  newestFirst(orders).forEach((order, index) => {
    if (isWalkInName(order.customer_name)) return;
    const id = customerId(order.customer_name);
    if (!rank.has(id)) rank.set(id, index);
  });
  return [...customers].sort((a, b) => {
    const byRecency =
      (rank.get(a.customer_id) ?? Number.POSITIVE_INFINITY) -
      (rank.get(b.customer_id) ?? Number.POSITIVE_INFINITY);
    if (byRecency !== 0) return byRecency;
    return a.name.localeCompare(b.name);
  });
}

function WalkInCustomerPicker({
  customers,
  disabled,
  onPick,
}: {
  customers: Customer[];
  disabled: boolean;
  onPick: (customerId: string) => void;
}) {
  if (customers.length === 0) return null;
  const recent = customers[0];

  return (
    <div className="mt-3 flex flex-col gap-2">
      <button
        type="button"
        disabled={disabled}
        onClick={() => onPick(recent.customer_id)}
        className="btn btn-quiet"
      >
        Use {recent.name}
        {recent.saved_addresses[0] ? ` · ${recent.saved_addresses[0]}` : ""}
      </button>
      {customers.length > 1 ? (
        <label className="label">
          Or pick someone else
          <select
            className={`${fieldClass} mt-1`}
            value=""
            disabled={disabled}
            aria-label="Pick a saved customer for this order"
            onChange={(event) => {
              const id = event.target.value;
              if (id) onPick(id);
            }}
          >
            <option value="">Your customers</option>
            {customers.map((customer) => (
              <option key={customer.customer_id} value={customer.customer_id}>
                {customer.name}
                {customer.saved_addresses[0]
                  ? ` · ${customer.saved_addresses[0]}`
                  : ""}
              </option>
            ))}
          </select>
        </label>
      ) : null}
    </div>
  );
}

export type NewOrderPrefill = { name: string; phone: string; token?: number };

function NewInquirySheet({
  skus,
  customers,
  prefill,
  onClose,
}: {
  skus: Sku[];
  customers: Customer[];
  prefill?: NewOrderPrefill | null;
  onClose: () => void;
}) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const [name, setName] = useState(prefill?.name ?? "");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState(prefill?.phone ?? "");
  const [phoneTouched, setPhoneTouched] = useState(!!prefill?.phone);
  const [skuId, setSkuId] = useState(skus[0]?.sku_id ?? "");
  const [qty, setQty] = useState("1");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const selected = skus.find((sku) => sku.sku_id === skuId);
  const parsedQty = parsePositiveInt(qty);
  const shortOnHand =
    selected && Number.isInteger(parsedQty) && parsedQty > 0
      ? selected.stock_qty < parsedQty
      : false;

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Same customer again: pre-fill their saved number (unless the vendor typed one).
  useEffect(() => {
    if (phoneTouched) return;
    const known = name.trim()
      ? findCustomerIn(customers, { name })
      : undefined;
    setPhone(known?.phone ?? "");
  }, [name, customers, phoneTouched]);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError(null);

    const customer = name.trim();
    if (!customer) {
      setError("Please type the customer’s name");
      return;
    }
    if (!skuId) {
      setError("Please pick a product");
      return;
    }
    if (!Number.isInteger(parsedQty) || parsedQty < 1) {
      setError("How many must be a whole number, 1 or more");
      return;
    }

    setBusy(true);
    try {
      await createPendingOrder({
        customer_name: customer,
        delivery_address: address.trim(),
        items: [{ product_id: skuId, quantity: parsedQty }],
        capture_method: "manual",
        intent_classification: "INQUIRY",
        customer_phone: phone,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the order. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-center">
      <div className="sheet-backdrop relative flex h-full w-full max-w-md items-end">
        <button
          type="button"
          className="absolute inset-0"
          aria-label="Close"
          onClick={onClose}
        />
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className="sheet-panel relative max-h-[90%] w-full overflow-y-auto px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-3"
        >
          <div className="sheet-grab" />
          <div className="mb-2 flex items-center justify-between">
            <h2 id={titleId} className="text-[20px] font-extrabold tracking-tight text-[#0F1A14]">
              New order
            </h2>
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="icon-btn bg-[#EEF3F0] text-[#2F3D35]"
            >
              <X className="size-5" aria-hidden />
            </button>
          </div>
          <p className="mb-4 text-[15px] leading-relaxed text-[#5D6B63]">
            This saves the order as <b>Not paid yet</b>. Your stock and money
            stay the same until you tap <b>Mark as sold</b>.
          </p>
          {skus.length === 0 ? (
            <p className="text-[15px] text-[#5D6B63]">
              Add a product in Stock Room first, then you can save an order.
            </p>
          ) : (
            <form onSubmit={onSubmit} className="flex flex-col gap-3">
              <label className="label">
                Customer name
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className={`${fieldClass} mt-1`}
                  autoComplete="name"
                  placeholder="Chioma"
                />
              </label>
              <PhoneField
                value={phone}
                onChange={(v) => {
                  setPhone(v);
                  setPhoneTouched(true);
                }}
                onContactName={(n) => setName((cur) => (cur.trim() ? cur : n))}
                onCustomerName={(n) => setName(n)}
              />
              <label className="label">
                Delivery address
                <input
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  className={`${fieldClass} mt-1`}
                  autoComplete="street-address"
                  placeholder="Lekki Phase 1"
                />
              </label>
              <label className="label">
                Product
                <select
                  required
                  value={skuId}
                  onChange={(e) => setSkuId(e.target.value)}
                  className={`${fieldClass} mt-1`}
                >
                  {skus.map((sku) => (
                    <option key={sku.sku_id} value={sku.sku_id}>
                      {sku.display_name} · {sku.stock_qty} left ·{" "}
                      {formatNaira(sku.unit_selling_price)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="label">
                How many?
                <input
                  required
                  inputMode="numeric"
                  value={qty}
                  onChange={(e) => setQty(e.target.value)}
                  className={`${fieldClass} mt-1`}
                />
              </label>
              {shortOnHand ? (
                <p className="rounded-xl bg-[#FEF0C7] px-3 py-2 text-[14px] font-semibold leading-relaxed text-[#7A4300]">
                  You only have {selected?.stock_qty} in stock. You can still
                  save this order, but add new stock before you mark it as sold.
                </p>
              ) : null}
              {error ? (
                <p className="rounded-xl bg-red-50 px-3 py-2 text-[14px] font-semibold text-red-800" role="alert">
                  {error}
                </p>
              ) : null}
              <button
                type="submit"
                disabled={busy}
                className="btn btn-primary mt-1 min-h-[54px]"
              >
                {busy ? "Saving…" : "Save order"}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

function OrderDetailSheet({
  order,
  allOrders,
  skus,
  customers,
  recent,
  busy,
  error,
  onConfirm,
  onCancel,
  onReturn,
  onAttachCustomer,
  onSendReceipt,
  onClose,
}: {
  order: Order;
  allOrders: Order[];
  skus: Sku[];
  customers: Customer[];
  recent: Customer[];
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
  onReturn: () => void;
  onAttachCustomer: (customerId: string) => void;
  onSendReceipt: () => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const [activeTab, setActiveTab] = useState<"details" | "history">("details");
  const [phoneDraft, setPhoneDraft] = useState("");
  const [phoneNote, setPhoneNote] = useState<string | null>(null);

  const pending = order.status === "PENDING_INQUIRY" && !order.ledger_committed;
  const confirmed = order.status === "CONFIRMED_SALE" && order.ledger_committed;
  const unparsed = pending && order.items.length === 0;
  const needsRestock = pending && !unparsed && orderNeedsRestock(order, skus);
  const walkIn = isWalkInName(order.customer_name);
  const index = useMemo(() => buildCustomerIndex(customers), [customers]);
  const linked = index.forOrder(order);
  const gross = orderGross(order.items);
  const snippet =
    order.delivery_address.trim() || linked?.saved_addresses[0] || "";
  const rawSnippet = order.raw_text?.trim() ?? "";

  const history = useMemo(() => {
    if (!linked) return [];
    return newestFirst(
      allOrders.filter(
        (o) =>
          o.status === "CONFIRMED_SALE" &&
          o.ledger_committed &&
          o.order_id !== order.order_id &&
          index.forOrder(o)?.customer_id === linked.customer_id,
      ),
    );
  }, [allOrders, order, linked, index]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const storedPhone = formatPhoneDisplay(linked?.phone);

  // Pre-fill from the saved number whenever the customer changes.
  useEffect(() => {
    setPhoneDraft(storedPhone);
  }, [storedPhone, order.order_id]);

  async function savePhone() {
    if (linked) await saveCustomerPhone(linked.customer_id, phoneDraft);
    else await setCustomerPhone(order.customer_name, phoneDraft);
    setPhoneNote(
      phoneDraft.trim() && !normalisePhone(phoneDraft)
        ? "Saved. This number may not work on WhatsApp, so check it."
        : phoneDraft.trim()
          ? "Number saved."
          : null,
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-center">
      <div className="sheet-backdrop relative flex h-full w-full max-w-md items-end">
        <button
          type="button"
          className="absolute inset-0"
          aria-label="Close"
          onClick={onClose}
        />
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className="sheet-panel relative max-h-[90%] w-full overflow-y-auto px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-3"
        >
          {/* Sheet header */}
          <div className="sheet-grab" />
          <div className="flex items-center justify-between gap-3">
            <p className="text-[13px] font-bold text-[#5D6B63]">{orderLabel(order)}</p>
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="icon-btn shrink-0 bg-[#EEF3F0] text-[#2F3D35]"
            >
              <X className="size-5" aria-hidden />
            </button>
          </div>

          {/* Receipt-style summary */}
          <div className="flex flex-col items-center gap-1 pb-4 pt-1 text-center">
            <span
              aria-hidden
              className={`flex size-14 items-center justify-center rounded-[18px] text-[22px] font-extrabold ${
                pending ? "bg-[#FFF1D9] text-[#B9770E]" : "bg-[#E4F1EA] text-[#0B4D35]"
              }`}
            >
              {order.customer_name.trim().charAt(0).toUpperCase() || "?"}
            </span>
            <h2 id={titleId} className="mt-1 max-w-full truncate text-[17px] font-extrabold text-[#0F1A14]">
              {order.customer_name}
            </h2>
            {!unparsed ? (
              <p className="amount text-[34px] font-extrabold leading-tight tracking-tight text-[#0F1A14]">
                {formatNaira(gross)}
              </p>
            ) : null}
            <span className={`pill ${pending ? "pill-amber" : confirmed ? "pill-green" : "pill-grey"}`}>
              {pending ? "Not paid yet" : confirmed ? "Sold" : "Returned"}
            </span>
          </div>

          {/* Tab switcher */}
          <div className="mb-4 flex gap-1 rounded-2xl bg-[#EEF3F0] p-1">
            <button
              type="button"
              onClick={() => setActiveTab("details")}
              className={`min-h-10 flex-1 rounded-xl py-2 text-[14px] font-bold transition-colors ${
                activeTab === "details"
                  ? "bg-white text-[#0B4D35] shadow-sm"
                  : "text-[#5D6B63]"
              }`}
            >
              Details
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("history")}
              className={`min-h-10 flex-1 rounded-xl py-2 text-[14px] font-bold transition-colors ${
                activeTab === "history"
                  ? "bg-white text-[#0B4D35] shadow-sm"
                  : "text-[#5D6B63]"
              }`}
            >
              Past orders{history.length > 0 ? ` (${history.length})` : ""}
            </button>
          </div>

          {/* Details tab */}
          {activeTab === "details" && (
            <div>
              {unparsed ? (
                <>
                  {rawSnippet ? (
                    <p className="line-clamp-4 whitespace-pre-wrap rounded-2xl bg-[#F3F6F4] p-3 text-[15px] text-[#0F1A14]">
                      {rawSnippet}
                    </p>
                  ) : null}
                  <p className="mt-2 text-[14px] font-semibold text-[#7A4300]">
                    We could not find a product in this chat yet. You cannot
                    mark it as sold until one is matched.
                  </p>
                </>
              ) : (
                <dl className="rounded-2xl border border-[#E3EAE6] px-4 text-[14px]">
                  <div className="flex justify-between gap-3 border-b border-dashed border-[#E3EAE6] py-2.5">
                    <dt className="text-[#5D6B63]">Item</dt>
                    <dd className="text-right font-bold text-[#0F1A14]">{formatLines(order.items)}</dd>
                  </div>
                  <div className="flex justify-between gap-3 border-b border-dashed border-[#E3EAE6] py-2.5">
                    <dt className="shrink-0 text-[#5D6B63]">Deliver to</dt>
                    <dd className="min-w-0 truncate text-right font-bold text-[#0F1A14]">
                      {snippet || <span className="font-medium text-[#93A098]">No address yet</span>}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3 border-b border-dashed border-[#E3EAE6] py-2.5">
                    <dt className="text-[#5D6B63]">Came in</dt>
                    <dd className="text-right font-bold text-[#0F1A14]">
                      {captureLabel(order.capture_method)} · {formatDateKey(order.date_key)}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3 py-2.5">
                    <dt className="text-[#5D6B63]">Customer is</dt>
                    <dd className="text-right font-bold text-[#0F1A14]">{intentLabel(order)}</dd>
                  </div>
                </dl>
              )}
              {!unparsed && rawSnippet ? (
                <p className="mt-2 line-clamp-3 whitespace-pre-wrap rounded-2xl bg-[#F3F6F4] p-3 text-[13.5px] italic text-[#2F3D35]">
                  “{rawSnippet}”
                </p>
              ) : null}

              {!walkIn || linked ? (
                <div className="mt-3 rounded-2xl bg-[#F3F6F4] px-3 py-3">
                  <PhoneField
                    value={phoneDraft}
                    onChange={(v) => {
                      setPhoneDraft(v);
                      setPhoneNote(null);
                    }}
                    label="Phone number (optional)"
                    ariaLabel="Customer phone number"
                  />
                  {phoneDraft.trim() !== storedPhone.trim() ? (
                    <button
                      type="button"
                      onClick={() => void savePhone()}
                      className="btn btn-secondary mt-2 w-full"
                    >
                      Save number
                    </button>
                  ) : null}
                  {phoneNote ? (
                    <p className="mt-1 text-[13px] font-semibold text-[#5D6B63]" role="status">
                      {phoneNote}
                    </p>
                  ) : null}
                </div>
              ) : null}

              {pending && walkIn ? (
                <WalkInCustomerPicker
                  customers={recent}
                  disabled={busy}
                  onPick={onAttachCustomer}
                />
              ) : null}

              {pending ? (
                <p className="mt-3 rounded-2xl bg-[#FEF6DC] px-3 py-2.5 text-[14px] font-semibold text-[#7A4300]">
                  Nothing has come out of your stock or into your money yet.
                  That happens when you tap Mark as sold.
                </p>
              ) : (
                <p className="mt-3 rounded-2xl bg-[#E4F8EE] px-3 py-2.5 text-[14px] font-semibold text-[#065F46]">
                  Done. Your stock is reduced and your profit is saved.
                </p>
              )}

              {needsRestock ? (
                <p className="mt-2 rounded-2xl bg-[#FDECEC] px-3 py-2.5 text-[14px] font-semibold text-[#9A2B2B]" role="status">
                  Not enough in stock. Add new stock before you mark this as sold.
                </p>
              ) : null}

              {error ? (
                <p className="mt-2 rounded-xl bg-red-50 px-3 py-2 text-[14px] font-semibold text-red-800" role="alert">
                  {error}
                </p>
              ) : null}

              <div className="mt-4 flex flex-col gap-2.5">
                {pending ? (
                  <>
                    <button
                      type="button"
                      disabled={
                        busy || order.ledger_committed || unparsed || needsRestock
                      }
                      onClick={onConfirm}
                      className="btn btn-success min-h-[54px]"
                    >
                      <Check className="size-5" strokeWidth={3} aria-hidden />
                      {confirmCtaLabel(order)}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={onCancel}
                      className="btn btn-quiet"
                    >
                      Cancel this order
                    </button>
                  </>
                ) : null}
                {confirmed ? (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={onSendReceipt}
                      className="btn btn-primary min-h-[54px]"
                    >
                      <Share2 className="size-5" aria-hidden />
                      Send receipt
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={onReturn}
                      className="btn btn-quiet"
                    >
                      Customer returned this
                    </button>
                  </>
                ) : null}
              </div>
            </div>
          )}

          {/* History tab */}
          {activeTab === "history" && (
            <div>
              {linked?.phone ? (
                <p className="amount mb-2 text-[14px] font-semibold text-[#5D6B63]">
                  {order.customer_name} · {formatPhoneDisplay(linked.phone)}
                </p>
              ) : null}
              {history.length === 0 ? (
                <div className="py-10 text-center">
                  <p className="text-[15px] text-[#5D6B63]">
                    No earlier orders from this customer yet
                  </p>
                </div>
              ) : (
                <ul className="divide-y divide-[#E9F0EC]">
                  {history.map((h) => (
                    <li key={h.order_id} className="py-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-[13px] font-semibold text-[#5D6B63]">
                            {formatDateKey(h.date_key)}
                          </p>
                          <p className="mt-0.5 truncate text-[15px] font-semibold text-[#0F1A14]">
                            {formatLines(h.items)}
                          </p>
                        </div>
                        <p className="amount shrink-0 text-[15px] font-bold text-[#065F46]">
                          {formatNaira(orderGross(h.items))}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function DevShortcuts({
  busy,
  onRun,
}: {
  busy: boolean;
  onRun: (action: () => Promise<void>) => void;
}) {
  return (
    <details className="mt-8 rounded-xl border border-dashed border-neutral-300 bg-white px-3 py-2">
      <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
        Dev shortcuts
      </summary>
      <p className="mt-2 text-xs leading-relaxed text-neutral-500">
        Same engine as Log inquiry. Cards land in the inbox above.
      </p>
      <div className="mt-2 flex flex-col gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            onRun(async () => {
              await createPendingOrder({
                customer_name: "Chioma",
                items: [{ product_id: SHOE_SKU, quantity: 2 }],
                capture_method: "manual",
                intent_classification: "INQUIRY",
              });
            })
          }
          className="min-h-11 rounded-lg border border-neutral-300 bg-neutral-50 px-3 text-sm font-medium text-neutral-900 disabled:opacity-50"
        >
          Add pending: 2× Black Shoes (Chioma)
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            onRun(async () => {
              await createPendingOrder({
                customer_name: "Amaka",
                items: [{ product_id: CAKE_SKU, quantity: 1 }],
                capture_method: "manual",
                intent_classification: "INQUIRY",
              });
            })
          }
          className="min-h-11 rounded-lg border border-neutral-300 bg-neutral-50 px-3 text-sm font-medium text-neutral-900 disabled:opacity-50"
        >
          Add pending: 1× Red Velvet Cake (OOS)
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            onRun(async () => {
              await createPendingOrder({
                customer_name: "ExpireMe",
                items: [{ product_id: SHOE_SKU, quantity: 2 }],
                capture_method: "manual",
                intent_classification: "INQUIRY",
                created_at: Date.now() - PENDING_TTL_MS - 60 * 60 * 1000,
              });
            })
          }
          className="min-h-11 rounded-lg border border-neutral-300 bg-neutral-50 px-3 text-sm font-medium text-neutral-900 disabled:opacity-50"
        >
          Add 73h-old pending
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            onRun(async () => {
              await expireStalePendingOrders();
            })
          }
          className="min-h-11 rounded-lg border border-neutral-300 bg-neutral-50 px-3 text-sm font-medium text-neutral-900 disabled:opacity-50"
        >
          Expire stale pending
        </button>
      </div>
    </details>
  );
}

type OrderFilter = "all" | "pending" | "sold";

export function OrderStream({
  onOpenCustomer,
  newOrderFor,
  onNewOrderConsumed,
  openOrder,
  onOpenOrderConsumed,
}: {
  onOpenCustomer: (customerId: string) => void;
  newOrderFor?: NewOrderPrefill | null;
  onNewOrderConsumed?: () => void;
  /** Open one order's sheet, e.g. when tapped on Home. */
  openOrder?: { id: string; token: number } | null;
  onOpenOrderConsumed?: () => void;
}) {
  const orders = useOrders();
  const skus = useSkus();
  const customers = useCustomers();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [prefill, setPrefill] = useState<NewOrderPrefill | null>(null);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [soldName, setSoldName] = useState<string | null>(null);
  const [receiptOrderId, setReceiptOrderId] = useState<string | null>(null);
  const [filter, setFilter] = useState<OrderFilter>("all");
  const [selecting, setSelecting] = useState(false);

  useEffect(() => {
    if (!openOrder) return;
    setSelectedOrderId(openOrder.id);
    onOpenOrderConsumed?.();
  }, [openOrder, onOpenOrderConsumed]);

  useEffect(() => {
    if (soldName === null) return;
    const t = window.setTimeout(() => setSoldName(null), 1300);
    return () => window.clearTimeout(t);
  }, [soldName]);

  // "New order" from a customer page or "Add as new customer" in search.
  useEffect(() => {
    if (!newOrderFor) return;
    setPrefill(newOrderFor);
    setSheetOpen(true);
    onNewOrderConsumed?.();
  }, [newOrderFor, onNewOrderConsumed]);

  const visible = useMemo(
    () => newestFirst((orders ?? []).filter(isInboxVisible)),
    [orders],
  );

  const customerIndex = useMemo(
    () => buildCustomerIndex(customers ?? []),
    [customers],
  );
  const phoneOf = (order: Order) => customerIndex.forOrder(order)?.phone;

  const selectedOrder = useMemo(
    () =>
      selectedOrderId
        ? (orders ?? []).find((o) => o.order_id === selectedOrderId)
        : undefined,
    [selectedOrderId, orders],
  );

  const receiptOrder = receiptOrderId
    ? (orders ?? []).find((o) => o.order_id === receiptOrderId)
    : undefined;

  async function run(orderId: string | null, action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    if (orderId) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[orderId];
        return next;
      });
    }
    try {
      await action();
    } catch (err) {
      if (orderId) {
        setErrors((prev) => ({
          ...prev,
          [orderId]:
            err instanceof Error ? err.message : "Something went wrong",
        }));
      }
    } finally {
      setBusy(false);
    }
  }

  async function onConfirm(orderId: string) {
    await run(orderId, async () => {
      const result = await commitConfirmedOrder(orderId);
      const message = formatCommitError(result, skus ?? []);
      if (message) {
        setErrors((prev) => ({ ...prev, [orderId]: message }));
      } else if (result.outcome === "committed") {
        const who = (orders ?? []).find((o) => o.order_id === orderId);
        setSoldName(who?.customer_name ?? "");
      }
    });
  }

  async function onCancel(orderId: string) {
    await run(orderId, async () => {
      await cancelOrArchiveOrder(orderId);
    });
  }

  async function onReturn(orderId: string) {
    await run(orderId, async () => {
      const result = await processReturn(orderId);
      const message = formatReturnError(result, skus ?? []);
      if (message) {
        setErrors((prev) => ({ ...prev, [orderId]: message }));
      }
    });
  }

  async function onAttachCustomer(orderId: string, customerIdValue: string) {
    await run(orderId, async () => {
      await attachCustomerToWalkInOrder(orderId, customerIdValue);
    });
  }

  function toggleCheck(orderId: string) {
    setDeleteError(null);
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });
  }

  function toggleAll() {
    setDeleteError(null);
    if (visible.every((o) => checkedIds.has(o.order_id))) {
      setCheckedIds(new Set());
    } else {
      setCheckedIds(new Set(visible.map((o) => o.order_id)));
    }
  }

  async function onDeleteSelected() {
    if (deleting) return;
    const ids = [...checkedIds];
    const toDelete = (orders ?? []).filter((o) => ids.includes(o.order_id));
    const blocked = toDelete.filter(
      (o) => o.status === "CONFIRMED_SALE" || o.status === "REFUNDED",
    );
    if (blocked.length > 0) {
      setDeleteError("Sold and returned orders cannot be deleted.");
      return;
    }
    setDeleting(true);
    try {
      await deleteOrders(ids);
      setCheckedIds(new Set());
      setDeleteError(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Could not delete. Please try again.");
    } finally {
      setDeleting(false);
    }
  }

  if (orders === undefined || skus === undefined || customers === undefined) {
    return (
      <section className="flex min-h-full flex-col items-center justify-center px-6 py-10 text-center">
        <h1 className="page-title">Order Stream</h1>
        <p className="mt-3 text-[15px] text-[#5D6B63]">Loading your orders…</p>
      </section>
    );
  }

  const catalog = [...skus].sort((a, b) =>
    a.display_name.localeCompare(b.display_name),
  );
  const directory = recentCustomers(customers, orders);
  const allChecked =
    visible.length > 0 && visible.every((o) => checkedIds.has(o.order_id));
  const someChecked = visible.some((o) => checkedIds.has(o.order_id));
  const waiting = visible.filter(
    (o) => o.status === "PENDING_INQUIRY" && !o.ledger_committed,
  ).length;

  const soldCount = visible.filter(
    (o) => o.status === "CONFIRMED_SALE" && o.ledger_committed,
  ).length;
  const shown = visible.filter((o) => {
    const p = o.status === "PENDING_INQUIRY" && !o.ledger_committed;
    return filter === "all" ? true : filter === "pending" ? p : !p;
  });
  const chips: { id: OrderFilter; label: string; n: number }[] = [
    { id: "all", label: "All", n: visible.length },
    { id: "pending", label: "Not paid", n: waiting },
    { id: "sold", label: "Sold", n: soldCount },
  ];

  return (
    <section className="flex min-h-full flex-col gap-3 px-4 pb-8 pt-2">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <h1 className="page-title">Orders</h1>
          <p className="page-sub">
            {visible.length === 0
              ? "Your customers’ orders show up here"
              : waiting > 0
                ? `${waiting} not paid yet`
                : "All your orders are sold"}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setPrefill(null);
            setSheetOpen(true);
          }}
          className="btn btn-success !min-h-10 !rounded-xl !px-3.5 text-[14px]"
        >
          <Plus className="size-4" strokeWidth={2.6} aria-hidden />
          New order
        </button>
      </div>
      <CustomerSearch
        onOpenCustomer={onOpenCustomer}
        onAddNew={(who) => {
          setPrefill(who);
          setSheetOpen(true);
        }}
      />

      {visible.length === 0 ? (
        <EmptyState
          art={<InboxArt className="w-full" />}
          title="No orders yet"
          body="Share a WhatsApp chat into OnRecord, or tap New order to add one."
        />
      ) : (
        <>
          <div className="flex items-center gap-2">
            <div className="-ml-4 flex flex-1 gap-2 overflow-x-auto pl-4">
              {chips.map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setFilter(chip.id)}
                  aria-pressed={filter === chip.id}
                  className={`shrink-0 rounded-full border px-3.5 py-1.5 text-[13px] font-bold ${
                    filter === chip.id
                      ? "border-[#0B4D35] bg-[#0B4D35] text-white"
                      : "border-[#E3EAE6] bg-white text-[#5D6B63]"
                  }`}
                >
                  {chip.label} <span className="amount">{chip.n}</span>
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                if (selecting) setCheckedIds(new Set());
                setSelecting(!selecting);
                setDeleteError(null);
              }}
              className="shrink-0 px-1 text-[13px] font-bold text-[#11674A]"
            >
              {selecting ? "Done" : "Select"}
            </button>
          </div>
          {selecting ? (
            <label className="flex min-h-9 items-center gap-2 px-1 text-[13px] font-bold text-[#2F3D35]">
              <input
                type="checkbox"
                aria-label="Select all orders"
                checked={allChecked}
                ref={(el) => {
                  if (el) el.indeterminate = someChecked && !allChecked;
                }}
                onChange={toggleAll}
                className="size-5 accent-[#0B4D35]"
              />
              Select all
            </label>
          ) : null}
          {shown.length === 0 ? (
            <p className="card px-4 py-6 text-center text-[14px] text-[#5D6B63]">
              {filter === "pending" ? "Nobody owes you right now." : "No sold orders yet."}
            </p>
          ) : (
            <ul className="card divide-y divide-[#EEF3F0] px-4">
              {shown.map((order, index) => {
                const isPending =
                  order.status === "PENDING_INQUIRY" && !order.ledger_committed;
                const isConfirmed =
                  order.status === "CONFIRMED_SALE" && order.ledger_committed;
                const unparsed = isPending && order.items.length === 0;
                const needsRestock =
                  isPending && !unparsed && orderNeedsRestock(order, skus);
                const gross = orderGross(order.items);
                const itemSummary = unparsed
                  ? "Needs a product"
                  : formatLines(order.items);
                const isChecked = checkedIds.has(order.order_id);
                const phone = phoneOf(order);

                return (
                  <li
                    key={order.order_id}
                    style={{ ["--i" as string]: Math.min(index, 8) }}
                    className={`anim-card -mx-4 px-4 py-3 ${isChecked ? "bg-[#EEF3F0]" : ""}`}
                  >
                    <div className="flex items-center gap-3">
                      {selecting ? (
                        <input
                          type="checkbox"
                          aria-label={`Select order for ${order.customer_name}`}
                          checked={isChecked}
                          onChange={() => toggleCheck(order.order_id)}
                          className="size-5 shrink-0 accent-[#0B4D35]"
                        />
                      ) : null}
                      <button
                        type="button"
                        onClick={() =>
                          selecting
                            ? toggleCheck(order.order_id)
                            : setSelectedOrderId(order.order_id)
                        }
                        className="flex min-w-0 flex-1 items-center gap-3 text-left"
                      >
                        <span
                          aria-hidden
                          className={`flex size-11 shrink-0 items-center justify-center rounded-[14px] text-[16px] font-extrabold ${
                            isPending
                              ? "bg-[#FFF1D9] text-[#B9770E]"
                              : isConfirmed
                                ? "bg-[#E4F1EA] text-[#0B4D35]"
                                : "bg-[#EEF3F0] text-[#5D6B63]"
                          }`}
                        >
                          {order.customer_name.trim().charAt(0).toUpperCase() || "?"}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[15px] font-bold text-[#0F1A14]">
                            {order.customer_name}
                          </span>
                          <span className="block truncate text-[12.5px] text-[#5D6B63]">
                            {itemSummary}
                            {phone ? ` · ${formatPhoneDisplay(phone)}` : ` · ${formatDateKey(order.date_key)}`}
                          </span>
                        </span>
                        <span className="shrink-0 text-right">
                          <span
                            className={`amount block text-[15px] font-extrabold ${
                              isPending ? "text-[#B9770E]" : isConfirmed ? "text-[#11674A]" : "text-[#5D6B63]"
                            }`}
                          >
                            {gross > 0 ? `${isConfirmed ? "+" : ""}${formatNaira(gross)}` : "—"}
                          </span>
                          <span
                            className={`pill mt-0.5 !px-1.5 !py-0.5 !text-[10.5px] ${
                              isPending ? "pill-amber" : isConfirmed ? "pill-green" : "pill-grey"
                            }`}
                          >
                            {isPending ? "Not paid" : isConfirmed ? "Sold" : "Returned"}
                          </span>
                        </span>
                      </button>
                      {!selecting && isConfirmed ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setReceiptOrderId(order.order_id)}
                          aria-label={`Send receipt to ${order.customer_name}`}
                          className="icon-btn !size-10 shrink-0 rounded-xl border border-[#E3EAE6] bg-white text-[#0B4D35]"
                        >
                          <Share2 className="size-4" aria-hidden />
                        </button>
                      ) : null}
                    </div>
                    {!selecting && isPending ? (
                      <div className="mt-2.5 flex gap-2">
                        <button
                          type="button"
                          disabled={
                            busy ||
                            order.ledger_committed ||
                            unparsed ||
                            needsRestock
                          }
                          onClick={() => onConfirm(order.order_id)}
                          aria-label={`Mark as sold for ${order.customer_name}`}
                          className="btn btn-success !min-h-10 flex-1 !rounded-xl text-[14px]"
                        >
                          <Check className="size-4" strokeWidth={3} aria-hidden />
                          Sold
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onCancel(order.order_id)}
                          aria-label={`Cancel order for ${order.customer_name}`}
                          className="btn btn-quiet !min-h-10 !rounded-xl !px-4 text-[14px]"
                        >
                          <X className="size-4" aria-hidden />
                          Cancel
                        </button>
                      </div>
                    ) : null}
                    {!selecting && isPending && (needsRestock || errors[order.order_id]) ? (
                      <p className="mt-1.5 text-[12.5px] font-semibold text-[#B91C1C]" role="status">
                        {errors[order.order_id] ?? "Not enough in stock. Add new stock first."}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      {isDev ? (
        <DevShortcuts busy={busy} onRun={(action) => run(null, action)} />
      ) : null}

      {sheetOpen ? (
        <NewInquirySheet
          skus={catalog}
          customers={customers}
          prefill={prefill}
          onClose={() => setSheetOpen(false)}
        />
      ) : null}

      {selectedOrder ? (
        <OrderDetailSheet
          order={selectedOrder}
          allOrders={orders}
          skus={skus}
          customers={customers}
          recent={directory}
          busy={busy}
          error={errors[selectedOrder.order_id] ?? null}
          onConfirm={() => onConfirm(selectedOrder.order_id)}
          onCancel={() => {
            void onCancel(selectedOrder.order_id);
            setSelectedOrderId(null);
          }}
          onReturn={() => onReturn(selectedOrder.order_id)}
          onAttachCustomer={(id) =>
            onAttachCustomer(selectedOrder.order_id, id)
          }
          onSendReceipt={() => setReceiptOrderId(selectedOrder.order_id)}
          onClose={() => setSelectedOrderId(null)}
        />
      ) : null}

      {receiptOrder &&
      receiptOrder.status === "CONFIRMED_SALE" &&
      receiptOrder.ledger_committed ? (
        <ReceiptSheet
          order={receiptOrder}
          phone={phoneOf(receiptOrder)}
          onClose={() => setReceiptOrderId(null)}
        />
      ) : null}

      {soldName !== null ? (
        <div
          className="pointer-events-none absolute inset-0 z-[70] flex flex-col items-center justify-center bg-[#0F1A14]/35"
          role="status"
          aria-live="polite"
        >
          <div className="relative flex size-28 items-center justify-center">
            <span className="anim-ring absolute inset-0 rounded-full bg-[#10B981]" />
            <span className="anim-pop flex size-24 items-center justify-center rounded-full bg-gradient-to-b from-[#14B882] to-[#0B9467] shadow-[0_12px_30px_-8px_rgba(11,148,103,0.8)]">
              <Check className="size-12 text-white" strokeWidth={3.5} aria-hidden />
            </span>
          </div>
          <p className="anim-toast mt-5 rounded-full bg-white px-5 py-2 text-[17px] font-extrabold text-[#065F46] shadow-lg">
            Sold{soldName ? ` to ${soldName}` : ""}!
          </p>
        </div>
      ) : null}

      {checkedIds.size > 0 ? (
        <div className="anim-toast absolute inset-x-0 bottom-[61px] z-20 border-t border-[#E3EAE6] bg-white px-4 shadow-[0_-8px_20px_-10px_rgba(11,77,53,0.3)]">
          <div className="flex min-h-16 items-center justify-between gap-3">
            <p className="text-[15px] font-bold text-[#0F1A14]">
              {checkedIds.size} selected
            </p>
            <button
              type="button"
              disabled={deleting}
              onClick={() => void onDeleteSelected()}
              className="btn btn-danger"
            >
              {deleting ? "Deleting…" : "Delete"}
            </button>
          </div>
          {deleteError ? (
            <p className="pb-2 text-[13px] font-semibold text-red-600" role="alert">
              {deleteError}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
