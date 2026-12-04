"use client";

import { useEffect, useState } from "react";
import { CustomerPage } from "@/components/customers/CustomerPage";
import { CustomersScreen } from "@/components/customers/CustomersScreen";
import { BusinessSheet } from "@/components/shell/BusinessSheet";
import { HomeScreen } from "@/components/home/HomeScreen";
import { AssistantSheet, type Incoming } from "@/components/assistant/AssistantSheet";
import { captureChatText } from "@/lib/ai/captureText";
import { hasAiConsent } from "@/lib/agent/consent";
import { takeSharedItem } from "@/lib/agent/shareInbox";
import type { CardOpen } from "@/lib/agent/types";
import { QuickCaptureModal } from "@/components/capture/QuickCaptureModal";
import { MoneyScreen } from "@/components/money/MoneyScreen";
import { SellScreen } from "@/components/sell/SellScreen";
import { DraggableFab } from "@/components/capture/DraggableFab";
import { OPEN_PAY_EVENT } from "@/components/pay/SendPaymentDetails";
import { BankAlertSheet } from "@/components/pay/BankAlertSheet";
import { looksLikeBankAlert } from "@/lib/alert/fallback";
import { PaymentDetailsScreen } from "@/components/pay/PaymentDetailsScreen";
import { ExpenseSheet } from "@/components/money/ExpenseSheet";
import { FAB_ACTION_BY_TAB, FAB_INFO, fabVisible, type FabAction } from "@/lib/fab/config";
import { useDialogOpen, useTyping } from "@/lib/fab/useFabVisibility";
import { ProfileSheet } from "@/components/shell/ProfileSheet";
import { ShopLinkScreen } from "@/components/shop/ShopLinkScreen";
import { useShopPublisher } from "@/lib/shop/usePublisher";
import { LINK_ORDERS_EVENT } from "@/lib/shop/import";
import { useOrders } from "@/lib/db/hooks";
import { StockRoom } from "@/components/inventory/StockRoom";
import { OrderStream, type NewOrderPrefill } from "@/components/orders/OrderStream";
import { BottomNav, type WorkspaceTab } from "@/components/shell/BottomNav";
import { AccountSheet } from "@/components/shell/AccountSheet";
import { AuthGate } from "@/components/auth/AuthGate";
import { StockCheckBanner } from "@/components/inventory/StockCheck";
import {
  EXPIRE_CHECK_INTERVAL_MS,
  expireStalePendingOrders,
} from "@/lib/db/transactions";

export default function Page() {
  return (
    <AuthGate>
      <Home />
    </AuthGate>
  );
}

function Home() {
  const [tab, setTab] = useState<WorkspaceTab>("home");
  const [openOrder, setOpenOrder] = useState<{ id: string; token: number } | null>(null);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [incoming, setIncoming] = useState<Incoming | null>(null);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [customersOpen, setCustomersOpen] = useState(false);
  const [businessOpen, setBusinessOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [shopOpen, setShopOpen] = useState(false);
  useShopPublisher();
  const allOrders = useOrders();
  const ordersNew = (allOrders ?? []).filter((o) => o.link_new && o.status === "PENDING_INQUIRY").length;
  const [linkToast, setLinkToast] = useState<number | null>(null);

  // 'You have 2 new orders from your link'
  useEffect(() => {
    let t = 0;
    const on = (e: Event) => {
      setLinkToast((e as CustomEvent<{ count: number }>).detail?.count ?? 1);
      window.clearTimeout(t);
      t = window.setTimeout(() => setLinkToast(null), 8000);
    };
    window.addEventListener(LINK_ORDERS_EVENT, on);
    return () => {
      window.removeEventListener(LINK_ORDERS_EVENT, on);
      window.clearTimeout(t);
    };
  }, []);

  // Tapping a push notification opens the app at /?open=orders.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get("open") === "orders") {
      setTab("order");
      window.history.replaceState(null, "", "/");
    }
  }, []);
  const [openProduct, setOpenProduct] = useState<{ key: string; token: number } | null>(null);
  const [addToken, setAddToken] = useState(0);
  const [expenseOpen, setExpenseOpen] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [businessFocus, setBusinessFocus] = useState(false);
  const [alertOpen, setAlertOpen] = useState<{ text: string; token: number } | null>(null);
  const dialogOpen = useDialogOpen();
  const typing = useTyping();
  const [pageId, setPageId] = useState<string | null>(null);
  const [pageOpen, setPageOpen] = useState(false);
  const [newOrderFor, setNewOrderFor] = useState<NewOrderPrefill | null>(null);

  function openCustomer(id: string) {
    setPageId(id);
    setPageOpen(true);
  }
  function closeCustomer() {
    setPageOpen(false);
    window.setTimeout(() => setPageId(null), 300);
  }

  function openFromCard(open: CardOpen) {
    setAssistantOpen(false);
    if (open.screen === "customer") openCustomer(open.customer_ref);
    else if (open.screen === "stock") setTab("stock");
    else if (open.screen === "statement") setTab("statement");
    else setTab("order");
  }

  function pressFab(action: FabAction) {
    if (action === "new_order") startNewOrder();
    else if (action === "add_product") setAddToken(Date.now());
    else setExpenseOpen(true);
  }

  function startNewOrder() {
    setTab("order");
    setNewOrderFor({ name: "", phone: "", token: Date.now() });
  }

  // Android share sheet: the service worker keeps the shared item on the
  // phone and sends us here with ?share=. Open the assistant with it attached.
  // Text only while offline, or before the vendor has agreed to AI, is saved
  // as a raw draft exactly as before.
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has("share")) return;
    window.history.replaceState(null, "", "/");
    void takeSharedItem().then(async (item) => {
      if (!item || (!item.text && item.files.length === 0)) return;
      // A bank alert shared from Messages or an email app opens the alert flow, not the order flow.
      if (item.files.length === 0 && looksLikeBankAlert(item.text)) {
        setTab("order");
        setAlertOpen({ text: item.text, token: Date.now() });
        return;
      }
      if (item.files.length === 0 && (!navigator.onLine || !hasAiConsent())) {
        await captureChatText({ raw_text: item.text, capture_method: "whatsapp_share_sheet" });
        setTab("order");
        return;
      }
      setIncoming({ text: item.text, files: item.files, token: Date.now() });
      setAssistantOpen(true);
    });
  }, []);

  useEffect(() => {
    const open = () => setPayOpen(true);
    window.addEventListener(OPEN_PAY_EVENT, open);
    return () => window.removeEventListener(OPEN_PAY_EVENT, open);
  }, []);

  useEffect(() => {
    void expireStalePendingOrders();
    const timer = window.setInterval(() => {
      void expireStalePendingOrders();
    }, EXPIRE_CHECK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <main className="min-h-0 flex-1 overflow-y-auto">
        <StockCheckBanner />
        <div key={tab} className="h-full" style={{ animation: "tabFadeIn 150ms ease" }}>
          {tab === "home" && (
            <HomeScreen
              onOpenProfile={() => setProfileOpen(true)}
              onOpenShopLink={() => setShopOpen(true)}
              onAsk={() => setAssistantOpen(true)}
              onGoMoney={() => setTab("statement")}
              onGoStock={() => setTab("stock")}
              onOpenOrder={(id) => {
                setTab("order");
                setOpenOrder({ id, token: Date.now() });
              }}
              onOpenProduct={(key) => {
                setTab("stock");
                setOpenProduct({ key, token: Date.now() });
              }}
            />
          )}
          {tab === "order" && (
            <OrderStream
              onAsk={() => setAssistantOpen(true)}
              onPasteChat={() => setCaptureOpen(true)}
              onPasteAlert={() => setAlertOpen({ text: "", token: Date.now() })}
              onOpenCustomer={openCustomer}
              openOrder={openOrder}
              onOpenOrderConsumed={() => setOpenOrder(null)}
              newOrderFor={newOrderFor}
              onNewOrderConsumed={() => setNewOrderFor(null)}
            />
          )}
          {tab === "sell" && (
            <SellScreen
              onAsk={() => setAssistantOpen(true)}
              onAddProduct={() => {
                setTab("stock");
                setAddToken(Date.now());
              }}
            />
          )}
          {tab === "stock" && <StockRoom onAsk={() => setAssistantOpen(true)} openKey={openProduct} addToken={addToken} />}
          {tab === "statement" && <MoneyScreen onAsk={() => setAssistantOpen(true)} onGoStock={() => setTab("stock")} />}
        </div>
      </main>
      {(() => {
        const action = FAB_ACTION_BY_TAB[tab];
        const info = FAB_INFO[action ?? "new_order"];
        const screenOpen =
          payOpen || assistantOpen || customersOpen || businessOpen || accountOpen || profileOpen || shopOpen || !!pageId || captureOpen || expenseOpen;
        return (
          <DraggableFab
            onClick={() => action && pressFab(action)}
            name={info.name}
            label={info.label}
            pageKey={`${tab}:${action ?? "none"}`}
            hidden={!fabVisible({ action, screenOpen, dialogOpen, typing })}
          />
        );
      })()}
      {linkToast !== null ? (
        <button
          type="button"
          onClick={() => {
            setTab("order");
            setLinkToast(null);
          }}
          role="status"
          className="anim-toast absolute inset-x-4 top-3 z-[65] flex min-h-12 items-center justify-center rounded-2xl bg-[#0B4D35] px-4 text-center text-[14.5px] font-extrabold text-white shadow-lg"
        >
          You have {linkToast} new order{linkToast === 1 ? "" : "s"} from your link
        </button>
      ) : null}
      <BottomNav tab={tab} onTabChange={setTab} ordersNew={ordersNew} />
      {customersOpen ? (
        <CustomersScreen
          onClose={() => setCustomersOpen(false)}
          onOpenCustomer={openCustomer}
        />
      ) : null}
      {pageId ? (
        <CustomerPage
          key={pageId}
          customerId={pageId}
          open={pageOpen}
          onClose={closeCustomer}
          onNewOrder={(who) => {
            setTab("order");
            setNewOrderFor({ ...who, token: Date.now() });
            setCustomersOpen(false);
            closeCustomer();
          }}
        />
      ) : null}
      {businessOpen ? (
        <BusinessSheet
          focusShop={businessFocus}
          onClose={() => {
            setBusinessOpen(false);
            setBusinessFocus(false);
          }}
          onOpenPay={() => setPayOpen(true)}
        />
      ) : null}
      {expenseOpen ? <ExpenseSheet onClose={() => setExpenseOpen(false)} /> : null}
      {accountOpen ? (
        <AccountSheet
          onClose={() => setAccountOpen(false)}
          onOpenShopLink={() => {
            setAccountOpen(false);
            setShopOpen(true);
          }}
          onOpenPay={() => setPayOpen(true)}
        />
      ) : null}
      {alertOpen ? (
        <BankAlertSheet
          key={alertOpen.token}
          initialText={alertOpen.text}
          onClose={() => setAlertOpen(null)}
          onOpenOrder={(id) => {
            setAlertOpen(null);
            setTab("order");
            setOpenOrder({ id, token: Date.now() });
          }}
        />
      ) : null}
      {payOpen ? (
        <PaymentDetailsScreen
          onClose={() => setPayOpen(false)}
          onOpenBusiness={() => {
            setPayOpen(false);
            setBusinessFocus(true);
            setBusinessOpen(true);
          }}
        />
      ) : null}
      {shopOpen ? <ShopLinkScreen onClose={() => setShopOpen(false)} /> : null}
      {profileOpen ? (
        <ProfileSheet
          onClose={() => setProfileOpen(false)}
          onCustomers={() => {
            setProfileOpen(false);
            setCustomersOpen(true);
          }}
          onBusiness={() => {
            setProfileOpen(false);
            setBusinessOpen(true);
          }}
          onAccount={() => {
            setProfileOpen(false);
            setAccountOpen(true);
          }}
        />
      ) : null}
      {assistantOpen ? (
        <AssistantSheet
          incoming={incoming}
          onClose={() => setAssistantOpen(false)}
          onOpen={openFromCard}
          onQuickCapture={() => setCaptureOpen(true)}
        />
      ) : null}
      <QuickCaptureModal
        open={captureOpen}
        onClose={() => setCaptureOpen(false)}
        onSaved={(kind) => {
          setAssistantOpen(false);
          if (kind === "expense") setTab("statement");
          else if (kind === "restock") setTab("stock");
          else setTab("order");
        }}
      />
    </div>
  );
}
