"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  useAccount,
  useConnect,
  useDisconnect,
  useSignMessage,
} from "wagmi";
import { injected } from "wagmi/connectors";
import {
  CheckCircle2,
  Eye,
  FlaskConical,
  HelpCircle,
  Loader2,
  Lock,
  MessageCircle,
  PartyPopper,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";

import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { HolderBadge } from "@/components/shared/holder-badge";
import { buildSiweMessage } from "@/lib/siwe";
import { walletConnectErrorMessage } from "@/lib/wallet-errors";
import { DEV_ADDRESS, isDevMockWalletActive } from "@/config/dev-mock-provider";
import { ApiRequestError, fetchApi } from "@/lib/api";
import { formatCompact, shortenAddress } from "@/lib/utils";
import { ErrorCode, type HolderClass } from "@/types";

type Phase =
  | "idle"
  | "fetching-nonce"
  | "awaiting-signature"
  | "verifying"
  | "success"
  | "not-in-snapshot"
  | "rejected"
  | "hardware-wallet-error"
  | "error";

interface VerifyResponseData {
  address: string;
  class: HolderClass;
  balanceRaw: string;
  balanceFormatted: string;
  rank: number;
  votingPower: number;
}

interface ConnectWalletDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * OMNOM-branded wallet connection + SIWE verification dialog.
 *
 * Phases:
 *   idle → user is shown the wallet list (RainbowKit handles selection) and,
 *   once connected, the "Verify your holdings" sign prompt.
 *
 * The full pipeline (nonce → sign → verify → JWT cookie) is orchestrated here.
 * On success the dialog shows the holder result then redirects to `next`
 * (default `/verify/result`).
 */
export function ConnectWalletDialog({
  open,
  onOpenChange,
}: ConnectWalletDialogProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { address, isConnected } = useAccount();
  const { connectAsync } = useConnect();
  const { disconnect } = useDisconnect();
  const { signMessageAsync } = useSignMessage();

  const [phase, setPhase] = useState<Phase>("idle");
  const [result, setResult] = useState<VerifyResponseData | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const startedRef = useRef(false);

  // Connect via the dev mock wallet's injected provider (dev only).
  // wagmi v2's connectAsync() returns a promise that rejects with the raw
  // connector error ({ code: 4001, message: "wallet must has at least one
  // account" }) — the bare `connect` (mutate) is fire-and-forget and throws
  // nothing at the call site. Without a catch the rejection is unhandled,
  // which Next's dev overlay prints as "[object Object]".
  const connectDevWallet = useCallback(() => {
    void connectAsync({ connector: injected() }).catch((err: unknown) => {
      setPhase("error");
      setErrorMsg(walletConnectErrorMessage(err));
    });
  }, [connectAsync]);

  // Guards against re-entrant verify runs. `isConnected` can flicker
  // mid-flow (WalletConnect session settle, hardware-wallet transport
  // hiccup); the flicker must not reset the phase or re-arm the auto-start
  // effect, or a second runVerify would overwrite the single-use server
  // nonce and the in-flight signature would fail with NONCE_EXPIRED.
  // Tracked as state (not a ref) because the render-time reset blocks below
  // need to read it.
  const [verifyInFlight, setVerifyInFlight] = useState(false);
  const runTokenRef = useRef(0);
  // Mirrors of the `open`/`isConnected`/`address` values, updated before
  // paint (see the effect below) so an in-flight async run can tell whether
  // it still owns the UI for the wallet it started with.
  const openRef = useRef(open);
  const connectedRef = useRef(isConnected);
  const addressRef = useRef(address);

  // Post-verify redirect target. Sanitized: `?next` is attacker-controllable
  // (and reachable through a single crafted /?login=1&next=… link now that
  // the deep link auto-opens the connect flow), so only a same-origin
  // relative path passes through.
  const nextPath = useMemo(() => {
    const requested = searchParams.get("next") ?? "/verify/result";
    return requested.startsWith("/") && !requested.startsWith("//")
      ? requested
      : "/verify/result";
  }, [searchParams]);

  // Reset when the dialog closes — state-during-render pattern to avoid
  // setState-in-effect.
  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (!open) {
      setPhase("idle");
      setResult(null);
      setErrorMsg("");
    }
  }

  // Reset the auth flow if the wallet disconnects mid-flow (C2.3), so the UI
  // doesn't get stuck in a signing/verifying phase with no connected account.
  // A TRANSIENT `isConnected` flicker while a run is in flight must not reset
  // anything (that re-fire is the nonce-overwrite bug); a real disconnect is
  // handled by the in-flight run's staleness check instead.
  const [prevConnected, setPrevConnected] = useState(isConnected);
  if (prevConnected !== isConnected) {
    setPrevConnected(isConnected);
    if (!isConnected && !verifyInFlight) {
      setPhase("idle");
    }
  }

  /**
   * Full SIWE pipeline: nonce → sign → verify → success/error.
   *
   * Implemented as a useCallback so the auto-start effect and retry button
   * share a single, stable function identity. This replaced the previous
   * "latest-ref" pattern (useEffect with no dep-array reassigning a ref on
   * every render) which was fragile under React Compiler and could leave the
   * dialog stuck in the "verifying" phase.
   *
   * Each run takes a token; after every await it checks that it is still the
   * latest run on an open dialog with a connected wallet before touching
   * state. A superseded run (a newer retry started) bails silently; a run
   * orphaned by a dialog close or a real disconnect resets the phase to idle
   * instead of resurrecting stale UI.
   */
  const runVerify = useCallback(
    async (walletAddress: string) => {
      const token = ++runTokenRef.current;
      setVerifyInFlight(true);
      const bailIfStale = (): boolean => {
        if (token !== runTokenRef.current) return true;
        // Also bail if the dialog closed, the wallet actually disconnected,
        // or the account switched mid-flow (a signature from the new account
        // would not match this run's nonce-1 message anyway).
        if (
          !openRef.current ||
          !connectedRef.current ||
          (addressRef.current !== undefined &&
            addressRef.current !== walletAddress)
        ) {
          setPhase("idle");
          setErrorMsg("");
          return true;
        }
        return false;
      };
      try {
        // 1. Fetch nonce.
        setPhase("fetching-nonce");
        const nonceRes = await fetchApi<{ nonce: string; issuedAt: string }>(
          "/api/v1/nonce",
          { method: "POST", body: { address: walletAddress } },
        );
        if (bailIfStale()) return;

        // 2. Build SIWE message + request signature.
        setPhase("awaiting-signature");
        const message = buildSiweMessage({
          address: walletAddress,
          nonce: nonceRes.nonce,
          issuedAt: nonceRes.issuedAt,
        });

        let signature: string;
        try {
          signature = await signMessageAsync({ message });
        } catch (signErr) {
          if (bailIfStale()) return;
          const err = signErr as {
            code?: number;
            message?: string;
            name?: string;
            shortMessage?: string;
          };
          const code = err.code;
          const errMsg = (
            err.shortMessage ||
            err.message ||
            ""
          ).toLowerCase();

          // ACTION REQUIRED patterns from Ledger / hardware wallets via
          // WalletConnect. The connector silently fails when the device is
          // locked, disconnected, or the WC session is invalid. We detect
          // the known error strings and show an actionable message.
          const isUserRejection =
            code === 4001 ||
            code === -32603 ||
            errMsg.includes("user rejected") ||
            errMsg.includes("rejected the request");

          const isHardwareIssue =
            // Ledger / hardware wallet specific
            errMsg.includes("ledger") ||
            errMsg.includes("device") ||
            errMsg.includes("not connected") ||
            errMsg.includes("disconnected") ||
            errMsg.includes("locked") ||
            errMsg.includes("no transport") ||
            errMsg.includes("transport") ||
            errMsg.includes("0x6700") || // Ledger: device locked
            errMsg.includes("0x6804") || // Ledger: cla not supported
            errMsg.includes("0x6a80") || // Ledger: data invalid
            errMsg.includes("6700") ||
            errMsg.includes("connection lost") ||
            errMsg.includes("session") ||
            // WalletConnect session errors
            errMsg.includes("matching key") ||
            errMsg.includes("no matching") ||
            errMsg.includes("proposal expired") ||
            errMsg.includes("relayer") ||
            errMsg.includes("timeout") ||
            errMsg.includes("timed out");

          if (isUserRejection && !isHardwareIssue) {
            setPhase("rejected");
            setErrorMsg(
              "You rejected the signature request. Try again when you're ready.",
            );
          } else if (isHardwareIssue) {
            console.error("[OMNOM] Hardware wallet signing error:", signErr);
            setPhase("hardware-wallet-error");
            setErrorMsg(
              "Your hardware wallet could not sign the message. " +
                "Make sure your device is connected, unlocked, and the " +
                "Ethereum app is open.",
            );
          } else {
            console.error("[OMNOM] Signature request failed:", signErr);
            setPhase("error");
            setErrorMsg("Signature request failed. Please try again.");
          }
          return;
        }
        if (bailIfStale()) return;

        // 3. Verify server-side (sets the httpOnly session cookie).
        setPhase("verifying");
        try {
          const data = await fetchApi<VerifyResponseData>("/api/v1/verify", {
            method: "POST",
            body: { message, signature },
          });
          if (bailIfStale()) return;
          setResult(data);
          setPhase("success");
        } catch (verifyErr) {
          if (bailIfStale()) return;
          const err = verifyErr as { code?: ErrorCode; message?: string };
          if (err.code === ErrorCode.NOT_IN_SNAPSHOT) {
            setPhase("not-in-snapshot");
          } else {
            setPhase("error");
            setErrorMsg(err.message ?? "Verification failed. Please try again.");
          }
        }
      } catch (err) {
        if (bailIfStale()) return;
        if (
          err instanceof ApiRequestError &&
          (err.code === ErrorCode.RATE_LIMITED || err.status === 429)
        ) {
          setPhase("error");
          setErrorMsg("Too many attempts. Please wait a few minutes and try again.");
        } else {
          setPhase("error");
          setErrorMsg("Something went wrong starting verification. Please try again.");
        }
      } finally {
        if (token === runTokenRef.current) {
          setVerifyInFlight(false);
        }
      }
    },
    [signMessageAsync],
  );

  // Keep the open/connected/address mirrors fresh (layout effect: before
  // paint, shrinking the window in which a resolving run can see a stale
  // mirror), and reset the started guard. A CLOSE always ends the dialog's
  // pipeline — any in-flight run is orphaned and bails at its next
  // staleness check — so the next open can auto-start fresh instead of
  // leaking `startedRef` past the close and leaving a reopened dialog dead
  // on idle (no way to retry or switch wallets). While the dialog stays
  // OPEN, only a disconnect re-arms the guard, and never while a run is in
  // flight (an `isConnected` flicker must not double-fire the pipeline).
  useLayoutEffect(() => {
    openRef.current = open;
    connectedRef.current = isConnected;
    addressRef.current = address;
    if (!open) {
      startedRef.current = false;
    } else if (!verifyInFlight && !isConnected) {
      startedRef.current = false;
    }
  }, [open, isConnected, verifyInFlight, address]);

  // Kick off the SIWE flow automatically once a wallet is connected inside
  // an open dialog.
  useEffect(() => {
    if (open && isConnected && address && phase === "idle" && !startedRef.current) {
      startedRef.current = true;
      void runVerify(address);
    }
  }, [open, isConnected, address, phase, runVerify]);

  const handleClose = useCallback(
    (openState: boolean) => {
      if (!openState) {
        // Terminal verification outcomes that cannot be retried directly
        // disconnect the wallet. Recoverable errors retain the connected wallet
        // so the user can retry or revisit verification from the account menu.
        if (
          isConnected &&
          (phase === "not-in-snapshot" || phase === "rejected")
        ) {
          disconnect();
        }
      }
      onOpenChange(openState);
    },
    [isConnected, phase, disconnect, onOpenChange],
  );

  const goToResult = useCallback(() => {
    handleClose(false);
    router.push(nextPath);
    router.refresh();
  }, [handleClose, router, nextPath]);

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-md gap-0 overflow-hidden px-4 py-6 sm:px-6 sm:py-8">
        <VisuallyHiddenTitle />
        <div className="px-6 pb-2 pt-6">
          <div className="flex items-center gap-2">
            <span className="text-lg font-bold tracking-tight">
              <span className="text-gold">OMNOM</span><span className="text-foreground">DAO</span>
            </span>
          </div>
        </div>

        <AnimatePresence mode="wait">
          <motion.div
            key={phase}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2 }}
            className="px-6 pb-6 pt-2"
          >
          <PhaseContent
            phase={phase}
            address={address}
            result={result}
            errorMsg={errorMsg}
            onRetry={() => address && void runVerify(address)}
            onContinue={goToResult}
            onDevConnect={connectDevWallet}
          />
          </motion.div>
        </AnimatePresence>
      </DialogContent>
    </Dialog>
  );
}

/* ── Phase content ───────────────────────────────────────────── */

function PhaseContent({
  phase,
  address,
  result,
  errorMsg,
  onRetry,
  onContinue,
  onDevConnect,
}: {
  phase: Phase;
  address: string | undefined;
  result: VerifyResponseData | null;
  errorMsg: string;
  onRetry: () => void;
  onContinue: () => void;
  onDevConnect: () => void;
}) {
  switch (phase) {
    case "idle":
      return <IdlePhase onDevConnect={onDevConnect} />;
    case "fetching-nonce":
    case "awaiting-signature":
    case "verifying":
      return (
        <LoadingPhase phase={phase} address={address} />
      );
    case "success":
      return <SuccessPhase result={result} onContinue={onContinue} />;
    case "not-in-snapshot":
      return <NotFoundPhase address={address} />;
    case "rejected":
      return <ErrorPhase title="Signature rejected" message={errorMsg} onRetry={onRetry} />;
    case "hardware-wallet-error":
      return <HardwareWalletErrorPhase message={errorMsg} onRetry={onRetry} />;
    case "error":
    default:
      return <ErrorPhase title="Verification failed" message={errorMsg} onRetry={onRetry} />;
  }
}

function IdlePhase({ onDevConnect }: { onDevConnect: () => void }) {
  // The active provider check also covers the enhanced mock wallet installation
  // flag set by the development mock-wallet module.
  const isDev = process.env.NODE_ENV === "development" && isDevMockWalletActive();
  
  return (
    <>
      <DialogTitle className="text-xl font-bold">Connect Your Wallet</DialogTitle>
      <DialogDescription className="mt-1 text-sm">
        Verify your $OMNOM holdings from the ever-held snapshots. It{"'"}s free —
        no gas, no transactions.
      </DialogDescription>

      {isDev && (
        <Button
          onClick={onDevConnect}
          className="mt-4 w-full gap-2 border border-gold/40 bg-gold/10 text-gold hover:bg-gold/20"
          variant="outline"
          size="lg"
        >
          <FlaskConical className="h-4 w-4" aria-hidden />
          Connect Dev Wallet
          <span className="text-xs text-text-dim">
            ({DEV_ADDRESS.slice(0, 6)}…{DEV_ADDRESS.slice(-4)})
          </span>
        </Button>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        <TrustBadge>
          <CheckCircle2 className="h-3.5 w-3.5 text-success" aria-hidden /> No gas fees
        </TrustBadge>
        <TrustBadge>
          <Eye className="h-3.5 w-3.5 text-muted-foreground" aria-hidden /> Read-only
        </TrustBadge>
        <TrustBadge>
          <Lock className="h-3.5 w-3.5 text-muted-foreground" aria-hidden /> No token access
        </TrustBadge>
      </div>
    </>
  );
}

function LoadingPhase({
  phase,
  address,
}: {
  phase: "fetching-nonce" | "awaiting-signature" | "verifying";
  address: string | undefined;
}) {
  const label =
    phase === "fetching-nonce"
      ? "Preparing verification…"
      : phase === "awaiting-signature"
        ? "Check your wallet to sign"
        : "Verifying your signature…";

  return (
    <div className="flex flex-col items-center gap-4 py-6 text-center">
      <Loader2 className="h-8 w-8 animate-spin text-gold" aria-hidden />
      <div>
        <DialogTitle className="text-lg font-semibold">{label}</DialogTitle>
        <DialogDescription className="mt-1 text-sm">
          {address ? (
            <>
              Connected: <span className="font-mono">{shortenAddress(address)}</span>
            </>
          ) : (
            "Connecting your wallet…"
          )}
        </DialogDescription>
      </div>
    </div>
  );
}

function SuccessPhase({
  result,
  onContinue,
}: {
  result: VerifyResponseData | null;
  onContinue: () => void;
}) {
  if (!result) return null;
  return (
    <div className="flex flex-col items-center gap-3 py-2 text-center">
      <div className="flex h-16 w-16 items-center justify-center rounded-full bg-success/15">
        <ShieldCheck className="h-9 w-9 text-success" aria-hidden />
      </div>
      <DialogTitle className="inline-flex items-center gap-2 text-xl font-bold text-success">
        You{"'"}re verified!
        <PartyPopper className="h-5 w-5" aria-hidden />
      </DialogTitle>
      <DialogDescription className="text-sm">
        Welcome to the $OMNOM DAO governance platform.
      </DialogDescription>

      <HolderBadge holderClass={result.class} size="lg" />

      <dl className="mt-2 w-full space-y-1.5 rounded-lg border border-border bg-bg-elevated/50 p-4 text-left text-sm">
        <Row label="Balance" value={`${formatCompact(result.balanceFormatted)} OMNOM`} />
        <Row label="Rank" value={`#${result.rank.toLocaleString()}`} />
        <Row label="Voting Power" value={formatCompact(result.votingPower)} />
      </dl>

      <Button onClick={onContinue} className="mt-2 w-full" size="lg">
        Continue
      </Button>
    </div>
  );
}

function NotFoundPhase({ address }: { address: string | undefined }) {
  return (
    <div className="flex flex-col items-center gap-3 py-2 text-center">
      <div className="flex h-16 w-16 items-center justify-center rounded-full bg-warning/15">
        <HelpCircle className="h-9 w-9 text-warning" aria-hidden />
      </div>
      <DialogTitle className="text-xl font-bold">Address not in snapshot</DialogTitle>
      <DialogDescription className="text-sm">
        We couldn{"'"}t find this wallet in the ever-held snapshot corpus.
      </DialogDescription>

      <div className="mt-1 w-full rounded-lg border border-border bg-bg-elevated/50 p-4 text-left text-xs text-muted-foreground">
        {address && (
          <p className="mb-2">
            <span className="text-text-dim">Wallet:</span>{" "}
            <span className="font-mono text-foreground">{shortenAddress(address)}</span>
          </p>
        )}
        <ul className="list-inside list-disc space-y-1">
          <li>You may have acquired $OMNOM after the snapshot date.</li>
          <li>You might be using a different wallet address.</li>
          <li>Tokens held on an exchange may not be counted.</li>
        </ul>
      </div>

      <div className="flex w-full flex-col gap-2">
        <Button
          variant="outline"
          className="w-full gap-1.5"
          onClick={() => window.open("https://t.me/omnomtoken_dc", "_blank", "noopener")}
        >
          <MessageCircle className="h-4 w-4" aria-hidden /> Get Help
        </Button>
      </div>
    </div>
  );
}

function HardwareWalletErrorPhase({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div className="flex flex-col items-center gap-3 py-2 text-center">
      <div className="flex h-16 w-16 items-center justify-center rounded-full bg-warning/15">
        <ShieldAlert className="h-9 w-9 text-warning" aria-hidden />
      </div>
      <DialogTitle className="text-xl font-bold">
        Hardware wallet issue
      </DialogTitle>
      <DialogDescription className="text-sm">{message}</DialogDescription>
      <div className="mt-1 w-full space-y-2 rounded-lg border border-border bg-bg-elevated/50 p-4 text-left text-xs text-muted-foreground">
        <p className="font-semibold text-foreground">Troubleshooting:</p>
        <ul className="list-inside list-disc space-y-1">
          <li>Connect your device directly via USB (avoid USB hubs).</li>
          <li>Unlock the device and open the Ethereum app.</li>
          <li>Enable &quot;Blind Signing&quot; in the Ethereum app settings if prompted.</li>
          <li>If using Ledger Live, make sure &quot;WalletConnect&quot; is enabled in Settings.</li>
          <li>Try disconnecting and reconnecting your wallet.</li>
        </ul>
      </div>
      <Button onClick={onRetry} variant="outline" className="mt-1">
        Try again
      </Button>
    </div>
  );
}

function ErrorPhase({
  title,
  message,
  onRetry,
}: {
  title: string;
  message: string;
  onRetry: () => void;
}) {
  return (
    <div className="flex flex-col items-center gap-3 py-2 text-center">
      <div className="flex h-16 w-16 items-center justify-center rounded-full bg-danger/15">
        <X className="h-9 w-9 text-danger" aria-hidden />
      </div>
      <DialogTitle className="text-xl font-bold">{title}</DialogTitle>
      <DialogDescription className="text-sm">{message}</DialogDescription>
      <Button onClick={onRetry} variant="outline" className="mt-1">
        Try again
      </Button>
    </div>
  );
}

/* ── Small presentational helpers ────────────────────────────── */

function TrustBadge({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center rounded-full border border-border bg-bg-elevated px-2.5 py-0.5 text-xs text-muted-foreground">
      {children}
    </span>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-mono font-semibold text-foreground">{value}</dd>
    </div>
  );
}

/** The visual header is custom; this satisfies Radix a11y requirements. */
function VisuallyHiddenTitle() {
  return (
    <DialogTitle className="sr-only">Connect your wallet to $OMNOM DAO</DialogTitle>
  );
}
