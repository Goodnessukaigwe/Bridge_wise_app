import { AppShell } from "@/components/shell/AppShell";

/** The vendor's app: splash, toasts and the phone-sized frame. Buyers on a shop link do not get this. */
export default function AppLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <AppShell>{children}</AppShell>;
}
