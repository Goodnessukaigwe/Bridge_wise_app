"use client";

import { focusOnce } from "@/lib/ui/focusOnce";
import { Check, ClipboardPaste, Landmark, Search, Share2, X } from "lucide-react";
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
import {
  groupProducts,
  isCounted,
  isMenu,
  lineLabel,
  orderAmount,
  parseOptionalNumber,
  priceText,
  safeQty,
  type ProductGroup,
} from "@/lib/stock/model";
import { attachCustomerToWalkInOrder, saveCustomerPhone, setCustomerPhone } from "@/lib/db/customers";
import { CustomerSearch } from "@/components/customers/CustomerSearch";
import { formatPhoneDisplay, openLink, whatsappUrl } from "@/lib/whatsapp";
import { SendPaymentDetails } from "@/components/pay/SendPaymentDetails";
import { AssistantButton } from "@/components/shell/AssistantButton";
import { buildCustomerIndex, findCustomerIn } from "@/lib/db/customerMatch";
import { customerId, db } from "@/lib/db/dexie";
import {
  cancelOrArchiveOrder,
  commitConfirmedOrder,
  createPendingOrder,
  deleteOrders,
  expireStalePendingOrders,
  PENDING_TTL_MS,
  processReturn,
  updatePendingOrder,
  type CommitOrderResult,
  type OrderLineInput,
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
  return items.map((line) => lineLabel(line)).join(", ");
}

/** The sale's amount, or `null` while it is not known yet. */
function orderGross(order: Pick<Order, "items" | "total_amount">): number | null {
  return orderAmount(order);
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

function productNameFor(id: string | undefined, skus: Sku[]): string {
  if (!id) return "";
  return skus.find((s) => s.sku_id === id)?.display_name ?? "";
}

function orderLabel(order: Pick<Order, "seq" | "date_key">): string {
  return `Order ${order.seq}, ${formatDateKey(order.date_key)}`;
}

export function formatCommitError(
  result: CommitOrderResult,
  skus: Sku[],
): string | null {
  if (result.outcome !== "aborted") return null;
  if (result.reason === "amount_needed") {
    return "Add the amount first, then mark it as sold.";
  }
  if (result.reason === "empty_items") {
    return "We could not find a product in this chat yet. Add the amount to mark it as sold.";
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

/** Only products with a stock count can run short. Others never block a sale. */
function orderNeedsRestock(order: Order, skus: Sku[]): boolean {
  if (order.items.length === 0) return false;
  const byId = new Map(skus.map((sku) => [sku.sku_id, sku]));
  const needed = new Map<string, number>();
  for (const line of order.items) {
    if (!line.product_id) continue;
    needed.set(
      line.product_id,
      (needed.get(line.product_id) ?? 0) + safeQty(line.quantity),
    );
  }
  for (const [skuId, quantity] of needed) {
    const sku = byId.get(skuId);
    if (!sku || !isCounted(sku)) continue;
    if (sku.stock_qty <= 0 || sku.stock_qty < quantity) return true;
  }
  return false;
}

function formatReturnError(
  result: ReturnOrderResult,
  skus: Sku[],
): string | null {
  if (result.outcome !== "aborted") return null;
  const name = productNameFor(result.sku_id, skus);
  return `We could not log this return${name ? ` for ${name}` : ""}. Nothing was changed.`;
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

const HINT_EMPTY = "Add at least one detail to save.";

function NewInquirySheet({
  skus,
  customers,
  prefill,
  onClose,
  onPasteChat,
  onPasteAlert,
}: {
  skus: Sku[];
  customers: Customer[];
  prefill?: NewOrderPrefill | null;
  onClose: () => void;
  onPasteChat?: () => void;
  onPasteAlert?: () => void;
}) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const [name, setName] = useState(prefill?.name ?? "");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState(prefill?.phone ?? "");
  const [phoneTouched, setPhoneTouched] = useState(!!prefill?.phone);
  const [groupKey, setGroupKey] = useState("");
  const [typeId, setTypeId] = useState("");
  const [itemName, setItemName] = useState("");
  const [qty, setQty] = useState("");
  const [price, setPrice] = useState("");
  const [total, setTotal] = useState("");
  const [hint, setHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(!!prefill?.phone);

  const groups = useMemo(() => groupProducts(skus), [skus]);
  const group: ProductGroup | undefined = groups.find((g) => g.key === groupKey);
  const selected: Sku | undefined = group
    ? group.hasTypes
      ? group.items.find((s) => s.sku_id === typeId)
      : group.items[0]
    : undefined;
  const parsedQty = parseOptionalNumber(qty, true);
  const shortOnHand =
    selected && isCounted(selected) && !parsedQty.blank && parsedQty.ok
      ? selected.stock_qty < parsedQty.value
      : false;

  useEffect(() => {
    focusOnce(closeRef);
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

  function pickProduct(key: string) {
    setGroupKey(key);
    setTypeId("");
    setHint(null);
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setHint(null);

    const nothing =
      !name.trim() &&
      !phone.trim() &&
      !address.trim() &&
      !groupKey &&
      !itemName.trim() &&
      !price.trim() &&
      !total.trim();
    if (nothing) {
      setHint(HINT_EMPTY);
      return;
    }

    // Format only: blank is always fine.
    const q = parseOptionalNumber(qty, true);
    const p = parseOptionalNumber(price);
    const t = parseOptionalNumber(total);
    if ((!q.blank && (!q.ok || q.value < 1)) || (!p.blank && !p.ok) || (!t.blank && !t.ok)) {
      setHint("Use numbers only for how many, price and total (no minus sign).");
      return;
    }
    const quantity = q.blank ? 1 : q.ok ? q.value : 1;
    const unitPrice = p.blank ? undefined : p.ok ? p.value : undefined;

    const items: OrderLineInput[] = [];
    if (selected) {
      items.push({ product_id: selected.sku_id, quantity, ...(unitPrice !== undefined ? { unit_price: unitPrice } : {}) });
    } else if (group) {
      // A product with types, but no type picked: keep the name only.
      items.push({ product_name: group.name, quantity, ...(unitPrice !== undefined ? { unit_price: unitPrice } : {}) });
    } else if (itemName.trim() || unitPrice !== undefined) {
      items.push({ product_name: itemName.trim(), quantity, ...(unitPrice !== undefined ? { unit_price: unitPrice } : {}) });
    }

    setBusy(true);
    try {
      await createPendingOrder({
        customer_name: name.trim(),
        delivery_address: address.trim(),
        items,
        total_amount: t.blank ? null : t.ok ? t.value : null,
        capture_method: "manual",
        intent_classification: "INQUIRY",
        customer_phone: phone,
      });
      onClose();
    } catch (err) {
      setHint(err instanceof Error ? err.message : "Could not save the order. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const productLabel = (g: ProductGroup) =>
    g.kind === "menu"
      ? `${g.name} · Menu`
      : g.hasTypes
        ? `${g.name} · ${g.items.length} types`
        : g.countedTypes > 0
          ? `${g.name} · ${g.totalLeft} left`
          : `${g.name} · Stock not counted`;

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
          {onPasteChat ? (
            <button
              type="button"
              onClick={() => {
                onClose();
                onPasteChat();
              }}
              className="btn btn-secondary mb-3 w-full !min-h-12"
            >
              <ClipboardPaste className="size-5" aria-hidden />
              Paste a WhatsApp chat
            </button>
          ) : null}
          {onPasteAlert ? (
            <button
              type="button"
              onClick={() => {
                onClose();
                onPasteAlert();
              }}
              className="btn btn-secondary mb-3 w-full !min-h-12"
            >
              <Landmark className="size-5" aria-hidden />
              Paste a bank alert
            </button>
          ) : null}
          <p className="mb-4 text-[15px] leading-relaxed text-[#5D6B63]">
            Fill in what you know. This saves the order as <b>Not paid yet</b>.
            Your stock and money stay the same until you tap <b>Mark as sold</b>.
          </p>
          <form onSubmit={onSubmit} className="flex flex-col gap-3" noValidate>
            <label className="label">
              Customer name
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={`${fieldClass} mt-1`}
                autoComplete="name"
                placeholder="Chioma"
              />
            </label>
            <label className="label">
              Product
              <select
                value={groupKey}
                onChange={(e) => pickProduct(e.target.value)}
                className={`${fieldClass} mt-1`}
              >
                <option value="">Not picked yet</option>
                {groups.map((g) => (
                  <option key={g.key} value={g.key}>
                    {productLabel(g)}
                  </option>
                ))}
              </select>
            </label>
            {group?.hasTypes ? (
              <div>
                <p className="label">Type</p>
                <div className="mt-1 flex flex-wrap gap-2" role="group" aria-label="Pick a type">
                  {group.items.map((s) => {
                    const on = s.sku_id === typeId;
                    const left = isCounted(s) ? ` · ${s.stock_qty} left` : "";
                    return (
                      <button
                        key={s.sku_id}
                        type="button"
                        aria-pressed={on}
                        onClick={() => setTypeId(on ? "" : s.sku_id)}
                        className={`rounded-full border px-3.5 py-2 text-[14px] font-bold ${
                          on
                            ? "border-[#0B4D35] bg-[#0B4D35] text-white"
                            : "border-[#D5DFD9] bg-white text-[#2F3D35]"
                        }`}
                      >
                        {(s.type_label ?? s.display_name) + left}
                      </button>
                    );
                  })}
                </div>
                {!typeId ? (
                  <p className="hint mt-1">Pick a type so your stock count stays right.</p>
                ) : null}
              </div>
            ) : null}
            <div className="grid grid-cols-2 gap-3">
              <label className="label">
                How many?
                <input
                  inputMode="numeric"
                  value={qty}
                  onChange={(e) => setQty(e.target.value)}
                  className={`${fieldClass} mt-1`}
                  placeholder="1"
                />
              </label>
              <label className="label">
                Price each (₦)
                <input
                  inputMode="decimal"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                  className={`${fieldClass} mt-1`}
                  placeholder={selected ? priceText(selected.unit_selling_price) : "Price not set"}
                />
              </label>
            </div>
            <button
              type="button"
              onClick={() => setMore(!more)}
              aria-expanded={more}
              className="flex min-h-11 items-center text-left text-[14px] font-extrabold text-[#11674A]"
            >
              {more ? "Fewer details" : "More details (phone, address, total)"}
            </button>
            {more ? (
              <div className="flex flex-col gap-3 rounded-2xl bg-[#F3F6F4] p-3">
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
            {!group ? (
              <label className="label">
                Or type the item
                <input
                  value={itemName}
                  onChange={(e) => setItemName(e.target.value)}
                  className={`${fieldClass} mt-1`}
                  placeholder="Something not in your stock"
                  autoComplete="off"
                />
              </label>
            ) : null}
            <label className="label">
              Total amount (₦)
              <input
                inputMode="decimal"
                value={total}
                onChange={(e) => setTotal(e.target.value)}
                className={`${fieldClass} mt-1`}
                placeholder="Leave blank to work it out"
              />
            </label>
              </div>
            ) : null}
            {selected && isMenu(selected) ? (
              <p className="hint">Menu items are always available, so no stock changes.</p>
            ) : null}
            {shortOnHand ? (
              <p className="rounded-xl bg-[#FEF0C7] px-3 py-2 text-[14px] font-semibold leading-relaxed text-[#7A4300]">
                You only have {selected && isCounted(selected) ? selected.stock_qty : 0} in stock. You can still
                save this order, but add new stock before you mark it as sold.
              </p>
            ) : null}
            {hint ? (
              <p className="rounded-xl bg-[#FEF6DC] px-3 py-2 text-[14px] font-semibold text-[#7A4300]" role="status">
                {hint}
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
  onDelete,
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
  onDelete: () => void;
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
  const gross = orderGross(order);
  // A draft with chat text but no product and no amount yet.
  const unparsed = pending && order.items.length === 0 && gross === null && !!order.raw_text?.trim();
  const noAmount = pending && gross === null;
  const needsRestock = pending && orderNeedsRestock(order, skus);
  const amountRef = useRef<HTMLInputElement>(null);
  // Opening the order is how the vendor says they have seen it.
  useEffect(() => {
    if (order.link_new) void db.orders.update(order.order_id, { link_new: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.order_id]);
  const [amountDraft, setAmountDraft] = useState(
    typeof order.total_amount === "number" ? String(order.total_amount) : "",
  );
  const [amountNote, setAmountNote] = useState<string | null>(null);
  const walkIn = isWalkInName(order.customer_name);
  const index = useMemo(() => buildCustomerIndex(customers), [customers]);
  const linked = index.forOrder(order);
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
    focusOnce(closeRef);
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
            {gross !== null ? (
              <p className="amount text-[34px] font-extrabold leading-tight tracking-tight text-[#0F1A14]">
                {formatNaira(gross)}
              </p>
            ) : (
              <p className="text-[18px] font-extrabold leading-tight text-[#93A098]">Price not set</p>
            )}
            <span className={`pill ${pending ? "pill-amber" : confirmed ? "pill-green" : "pill-grey"}`}>
              {pending ? "Not paid yet" : confirmed ? "Sold" : order.source === "quick_sale" ? "Undone" : "Returned"}
            </span>
          </div>

          {error ? (
            <p className="mb-3 rounded-xl bg-red-50 px-3 py-2 text-[14px] font-semibold text-red-800" role="alert">
              {error}
            </p>
          ) : null}
          <div className="mb-4 flex flex-col gap-2.5">
                {pending ? (
                  <>
                    <button
                      type="button"
                      disabled={busy || order.ledger_committed || needsRestock}
                      onClick={noAmount ? () => amountRef.current?.focus() : onConfirm}
                      className="btn btn-success min-h-[54px]"
                    >
                      <Check className="size-5" strokeWidth={3} aria-hidden />
                      {noAmount ? "Add the amount to mark as sold" : confirmCtaLabel(order)}
                    </button>
                    <SendPaymentDetails
                      customer={walkIn ? null : order.customer_name}
                      phone={linked?.phone ?? order.customer_phone}
                      total={gross}
                    />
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
                      {order.source === "quick_sale" ? "Undo this sale" : "Customer returned this"}
                    </button>
                  </>
                ) : null}
                {pending ? (
              <button
                type="button"
                disabled={busy}
                onClick={onDelete}
                className="min-h-11 text-[13.5px] font-bold text-[#556259] underline underline-offset-2"
              >
                Delete this order
              </button>
            ) : null}
          </div>

          {order.source === "shop_link" ? (
            <div className="mb-4 rounded-2xl border border-[#C9E0D2] bg-[#EEF6F1] p-3 text-[14px]">
              <p className="text-[12.5px] font-extrabold uppercase tracking-wide text-[#11674A]">
                From your link{order.link_code ? ` · order ${order.link_code}` : ""}
              </p>
              <p className="mt-1 font-bold text-[#0F1A14]">{order.customer_name}</p>
              {order.customer_phone ? <p className="amount text-[#2F3D35]">{formatPhoneDisplay(order.customer_phone)}</p> : null}
              {order.buyer_note ? <p className="mt-1 whitespace-pre-wrap text-[#2F3D35]">{order.buyer_note}</p> : null}
              {normalisePhone(order.customer_phone) ? (
                <button
                  type="button"
                  onClick={() =>
                    openLink(
                      whatsappUrl(
                        `Hello ${order.customer_name}, thank you for your order${order.link_code ? ` ${order.link_code}` : ""}.`,
                        order.customer_phone,
                      ),
                    )
                  }
                  className="btn btn-lime mt-2 w-full !min-h-11"
                >
                  Open their WhatsApp chat
                </button>
              ) : null}
            </div>
          ) : null}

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
                    <dt className="shrink-0 text-[#5D6B63]">Item</dt>
                    <dd className="min-w-0 text-right font-bold text-[#0F1A14]">
                      {order.items.length === 0 ? (
                        <span className="font-medium text-[#93A098]">No items yet</span>
                      ) : (
                        order.items.map((l, i) => (
                          <span key={i} className="block">
                            {lineLabel(l)}
                            <span className="ml-1.5 font-medium text-[#5D6B63]">
                              {priceText(l.unit_selling_price)}
                            </span>
                          </span>
                        ))
                      )}
                    </dd>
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

              {pending ? (
                <div className="mt-3 rounded-2xl bg-[#F3F6F4] px-3 py-3">
                  <label className="label" htmlFor={`${titleId}-amount`}>
                    Amount for this order (₦)
                  </label>
                  <div className="mt-1 flex gap-2">
                    <input
                      id={`${titleId}-amount`}
                      ref={amountRef}
                      inputMode="decimal"
                      value={amountDraft}
                      onChange={(e) => {
                        setAmountDraft(e.target.value);
                        setAmountNote(null);
                      }}
                      placeholder={gross !== null ? String(gross) : "Type the amount"}
                      className="field w-0 flex-1"
                    />
                    {amountDraft.trim() !== (typeof order.total_amount === "number" ? String(order.total_amount) : "") ? (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={async () => {
                          const parsed = parseOptionalNumber(amountDraft);
                          if (!parsed.blank && !parsed.ok) {
                            setAmountNote("Use numbers only, with no minus sign.");
                            return;
                          }
                          await updatePendingOrder({
                            order_id: order.order_id,
                            total_amount: parsed.blank ? null : parsed.ok ? parsed.value : null,
                          });
                          setAmountNote(parsed.blank ? "Amount cleared." : "Amount saved.");
                        }}
                      >
                        Save
                      </button>
                    ) : null}
                  </div>
                  <p className="hint mt-1" role="status">
                    {amountNote ??
                      (order.total_amount != null
                        ? "This total is used as the sale amount."
                        : "Leave blank to use the item prices.")}
                  </p>
                </div>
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
              {order.paid_note ? (
                <p className="mt-2 rounded-2xl bg-[#F3F6F4] px-3 py-2.5 text-[14px] font-semibold text-[#2F3D35]">{order.paid_note}</p>
              ) : null}

              {needsRestock ? (
                <p className="mt-2 rounded-2xl bg-[#FDECEC] px-3 py-2.5 text-[14px] font-semibold text-[#9A2B2B]" role="status">
                  Not enough in stock. Add new stock before you mark this as sold.
                </p>
              ) : null}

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
                          {orderGross(h) !== null ? formatNaira(orderGross(h) ?? 0) : "Price not set"}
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
  onAsk,
  onPasteChat,
  onPasteAlert,
  onOpenCustomer,
  newOrderFor,
  onNewOrderConsumed,
  openOrder,
  onOpenOrderConsumed,
}: {
  onAsk?: () => void;
  /** Opens the old Quick Capture, to turn a pasted WhatsApp chat into an order. */
  onPasteChat?: () => void;
  /** Opens the Paste a bank alert screen. */
  onPasteAlert?: () => void;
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
  const [searchOpen, setSearchOpen] = useState(false);
  const [soldName, setSoldName] = useState<string | null>(null);
  const [receiptOrderId, setReceiptOrderId] = useState<string | null>(null);
  const [filter, setFilter] = useState<OrderFilter | null>(null);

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

  async function onDelete(orderId: string) {
    await run(orderId, async () => {
      await deleteOrders([orderId]);
    });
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
  const waiting = visible.filter(
    (o) => o.status === "PENDING_INQUIRY" && !o.ledger_committed,
  ).length;

  const soldCount = visible.filter(
    (o) => o.status === "CONFIRMED_SALE" && o.ledger_committed,
  ).length;
  // Show the unpaid orders first; if there are none, show the sold ones.
  const active: OrderFilter = filter ?? (waiting > 0 || soldCount === 0 ? "pending" : "sold");
  const shown = visible.filter((o) => {
    const p = o.status === "PENDING_INQUIRY" && !o.ledger_committed;
    return active === "pending" ? p : !p;
  });
  const chips: { id: OrderFilter; label: string; n: number }[] = [
    { id: "pending", label: "Not paid", n: waiting },
    { id: "sold", label: "Sold", n: visible.length - waiting },
  ];

  return (
    <section className="flex min-h-full flex-col gap-3 px-4 pb-28 pt-2">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <h1 className="page-title">Orders</h1>
        </div>
        {onAsk ? <AssistantButton onAsk={onAsk} /> : null}
        <button
          type="button"
          onClick={() => setSearchOpen(!searchOpen)}
          aria-label="Search customers"
          aria-expanded={searchOpen}
          className="icon-btn border border-[#E3EAE6] bg-white text-[#0B4D35]"
        >
          <Search className="size-5" aria-hidden />
        </button>
      </div>
      {searchOpen ? (
        <CustomerSearch
          onOpenCustomer={onOpenCustomer}
          onAddNew={(who) => {
            setPrefill(who);
            setSheetOpen(true);
          }}
        />
      ) : null}

      {visible.length === 0 ? (
        <EmptyState
          art={<InboxArt className="w-full" />}
          title="No orders yet"
          body="Tap the green plus to add an order, or share a WhatsApp chat into OnRecord."
        />
      ) : (
        <>
          {onPasteAlert && waiting > 0 ? (
            <button
              type="button"
              onClick={onPasteAlert}
              className="flex min-h-11 items-center justify-center gap-2 rounded-2xl border border-dashed border-[#9FB6A9] px-4 text-[14px] font-extrabold text-[#0B4D35] active:bg-[#E4F1EA]"
            >
              <Landmark className="size-[18px]" aria-hidden />
              Paste a bank alert
            </button>
          ) : null}
          <div role="group" aria-label="Which orders" className="flex gap-1 rounded-2xl bg-[#E7EEEA] p-1">
            {chips.map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => setFilter(chip.id)}
                aria-pressed={active === chip.id}
                className={`min-h-11 flex-1 rounded-xl text-[13.5px] font-extrabold ${
                  active === chip.id ? "bg-white text-[#0B4D35] shadow-sm" : "text-[#556259]"
                }`}
              >
                {chip.label} <span className="amount">{chip.n}</span>
              </button>
            ))}
          </div>
          {shown.length === 0 ? (
            <p className="card px-4 py-6 text-center text-[14px] text-[#556259]">
              {active === "pending" ? "Nobody owes you right now." : "No sold orders yet."}
            </p>
          ) : (
            <ul className="card divide-y divide-[#EEF3F0] px-4">
              {shown.map((order, index) => {
                const isPending =
                  order.status === "PENDING_INQUIRY" && !order.ledger_committed;
                const isConfirmed =
                  order.status === "CONFIRMED_SALE" && order.ledger_committed;
                const gross = orderGross(order);
                const needsRestock = isPending && orderNeedsRestock(order, skus);
                const itemSummary =
                  order.items.length === 0
                    ? gross === null
                      ? "No items yet"
                      : "Amount only"
                    : formatLines(order.items);
                const phone = phoneOf(order);
                return (
                  <li key={order.order_id} style={{ ["--i" as string]: Math.min(index, 8) }} className="anim-card">
                    <button
                      type="button"
                      onClick={() => setSelectedOrderId(order.order_id)}
                      aria-label={`${order.customer_name}, ${itemSummary}. Open`}
                      className="flex min-h-16 w-full items-center gap-3 py-2.5 text-left"
                    >
                      <span
                        aria-hidden
                        className={`flex size-11 shrink-0 items-center justify-center rounded-[14px] text-[16px] font-extrabold ${
                          isPending
                            ? "bg-[#FFF1D9] text-[#8F5A00]"
                            : isConfirmed
                              ? "bg-[#E4F1EA] text-[#0B4D35]"
                              : "bg-[#EEF3F0] text-[#556259]"
                        }`}
                      >
                        {order.customer_name.trim().charAt(0).toUpperCase() || "?"}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate text-[15px] font-bold text-[#0F1A14]">{order.customer_name}</span>
                          {order.link_new ? (
                            <span className="pill pill-lime shrink-0 !px-1.5 !py-0.5 !text-[10.5px]">New</span>
                          ) : null}
                        </span>
                        <span className="block truncate text-[12.5px] text-[#556259]">
                          {itemSummary}
                          {phone ? ` · ${formatPhoneDisplay(phone)}` : ` · ${formatDateKey(order.date_key)}`}
                        </span>
                        {order.source === "shop_link" ? (
                          <span className="block text-[12px] font-bold text-[#11674A]">From your link{order.link_code ? ` · ${order.link_code}` : ""}</span>
                        ) : null}
                        {needsRestock ? (
                          <span className="block text-[12px] font-bold text-[#B93A3A]">Needs stock first</span>
                        ) : null}
                      </span>
                      <span className="shrink-0 text-right">
                        <span
                          className={`amount block text-[15px] font-extrabold ${
                            isPending ? "text-[#8F5A00]" : isConfirmed ? "text-[#11674A]" : "text-[#556259]"
                          }`}
                        >
                          {gross !== null ? `${isConfirmed ? "+" : ""}${formatNaira(gross)}` : "Price not set"}
                        </span>
                        {!isPending && !isConfirmed ? (
                          <span className="pill pill-grey !px-1.5 !py-0.5 !text-[10.5px]">{order.source === "quick_sale" ? "Undone" : "Returned"}</span>
                        ) : null}
                      </span>
                    </button>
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
          onPasteChat={onPasteChat}
          onPasteAlert={onPasteAlert}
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
          onDelete={() => {
            void onDelete(selectedOrder.order_id);
            setSelectedOrderId(null);
          }}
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

    </section>
  );
}
