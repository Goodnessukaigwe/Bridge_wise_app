"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AuthFlow } from "@/components/auth/AuthFlow";
import { Onboarding } from "@/components/auth/Onboarding";
import { getAuthSnapshot, getServerAuthSnapshot, subscribeAuth } from "@/lib/auth/client";
import { startSync, syncNow } from "@/lib/sync/runner";

export function useAuth() {
  return useSyncExternalStore(subscribeAuth, getAuthSnapshot, getServerAuthSnapshot);
}

/** Fired by the header when the vendor taps "Log in to sync". */
export const REAUTH_EVENT = "onrecord-reauth";

/**
 * The app needs one sign-in; after that it opens offline from the local
 * record of who is signed in. If the server later ends the session, the
 * vendor is asked for the password again and nothing local is touched.
 */
export function AuthGate({ children }: { children: React.ReactNode }) {
  const auth = useAuth();
  const [reauthHidden, setReauthHidden] = useState(false);
  const wasEnded = useRef(false);

  useEffect(() => startSync(), []);

  useEffect(() => {
    const show = () => setReauthHidden(false);
    window.addEventListener(REAUTH_EVENT, show);
    return () => window.removeEventListener(REAUTH_EVENT, show);
  }, []);

  useEffect(() => {
    if (wasEnded.current && !auth.sessionEnded) void syncNow();
    wasEnded.current = auth.sessionEnded;
  }, [auth.sessionEnded]);

  if (!auth.ready) return null;
  if (!auth.account) return <AuthFlow />;
  if (auth.onboarding) return <Onboarding />;
  return (
    <>
      {children}
      {auth.sessionEnded && !reauthHidden ? (
        <div className="app-surface absolute inset-0 z-[70] flex flex-col">
          <AuthFlow reauthEmail={auth.account.email} onCancel={() => setReauthHidden(true)} />
        </div>
      ) : null}
    </>
  );
}
