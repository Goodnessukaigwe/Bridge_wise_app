import type { WorkspaceTab } from "@/components/shell/BottomNav";

/**
 * What the floating green plus does on each page. One small table, so it is
 * easy to change later. `null` means the button is hidden on that page.
 */
export type FabAction = "new_order" | "add_product" | "add_expense";

export const FAB_ACTION_BY_TAB: Record<WorkspaceTab, FabAction | null> = {
  home: "new_order",
  order: "new_order",
  sell: null,
  stock: "add_product",
  statement: "add_expense",
};

/** `label` is the short pill that shows for a moment; `name` is what a screen reader hears. */
export const FAB_INFO: Record<FabAction, { label: string; name: string }> = {
  new_order: { label: "New order", name: "New order" },
  add_product: { label: "Add product", name: "Add product" },
  add_expense: { label: "Add expense", name: "Add expense" },
};

/** How long the label pill stays beside the button after the page changes. */
export const FAB_LABEL_MS = 2000;

/**
 * Whether the button shows. It is hidden when the page has no action for it,
 * when any screen, form or sheet is open over the page, and while the keyboard
 * is open (the vendor is typing).
 */
export function fabVisible(input: {
  action: FabAction | null;
  /** A page-level screen is open (customers, account, assistant, and so on). */
  screenOpen: boolean;
  /** Any modal dialog is in the page (a sheet, a form, a slide-in page). */
  dialogOpen: boolean;
  /** The vendor is typing in a box. */
  typing: boolean;
}): boolean {
  return input.action !== null && !input.screenOpen && !input.dialogOpen && !input.typing;
}
