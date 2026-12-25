"use client";

import { useEffect } from "react";
import { toast } from "sonner";

import { isWalletConnectRejection, walletConnectErrorMessage } from "@/lib/wallet-errors";

/**
 * Catches wallet-connect promise rejections that escape RainbowKit's own
 * wallet-picker rows.
 *
 * RainbowKit's picker calls `connectWallet(wallet)` inside an onClick with no
 * `.catch()` (node_modules/@rainbow-me/rainbowkit/dist/index.js:
 * `onClick: () => connectWallet(wallet)`). When a connector rejects — e.g.
 * WalletConnect's `{ code: 4001, message: "wallet must has at least one
 * account" }` — the rejection is unhandled. In Next.js dev that prints the
 * literal object in the error overlay (`Error Message [object Object]`), which
 * is what the operator reported on /vote.
 *
 * This guard intercepts ONLY wallet-connect-shaped rejections, shows the
 * normalized sentence as a toast, and calls `preventDefault()` so the dev
 * overlay does not print `[object Object]`. Everything else keeps its normal
 * handling.
 */
export function WalletConnectErrorGuard() {
  useEffect(() => {
    if (typeof window === "undefined") return;

    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      if (!isWalletConnectRejection(reason)) return;

      // Already normalized by our own catch blocks? A rejection that reached
      // here is by definition unhandled — surface it once, readably.
      const message = walletConnectErrorMessage(reason);
      toast.error(message);
      event.preventDefault();

      // Keep a dev-only breadcrumb so the next person can see the original
      // object without the overlay printing "[object Object]".
      if (process.env.NODE_ENV === "development") {
        console.warn("[OMNOM] wallet connect rejected:", { code: (reason as { code?: unknown })?.code, message });
      }
    };

    window.addEventListener("unhandledrejection", onUnhandledRejection);
    return () => window.removeEventListener("unhandledrejection", onUnhandledRejection);
  }, []);

  return null;
}
