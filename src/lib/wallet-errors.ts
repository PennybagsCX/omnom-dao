/**
 * Wallet connection error normalization.
 *
 * wagmi v2's `connect`/`connectAsync` reject with the RAW connector error, and
 * connectors are not consistent about the shape:
 *
 *   - EIP-1193 / MetaMask rejections: `{ code: 4001, message: "user rejected" }`
 *   - WalletConnect SDK errors: `{ code: 4001, message: "wallet must has at least one account" }`
 *   - viem wrapping: `{ shortMessage, message, code, name: "UserRejectedRequestError" }`
 *   - plain strings, or an Error instance
 *
 * RainbowKit's wallet-picker rows call `connectWallet(wallet)` in an onClick
 * with no `.catch()` (rainbowkit/dist/index.js `onClick: () => connectWallet(wallet)`),
 * so a connector rejection surfaces as an unhandled promise rejection. Next.js's
 * dev overlay then renders the literal object as `[object Object]` — the
 * operator-visible symptom on /vote. We normalise the rejection into a readable
 * sentence and (in `WalletConnectErrorGuard`) toast it instead of letting the
 * overlay print `[object Object]`.
 */

/** A wagmi/viem/connector error — every field is optional because the shape varies. */
export interface WalletConnectErrorLike {
  code?: number | string;
  name?: string;
  message?: string;
  shortMessage?: string;
  details?: string;
  cause?: unknown;
}

const INSTALL_HINT =
  "No wallet account found — install a wallet extension (MetaMask, Rabby, Brave) or connect one, then try again.";

/** Extract a lower-case haystack from any thrown value. */
function haystack(err: unknown): string {
  if (err === null || err === undefined) return "";
  if (typeof err === "string") return err.toLowerCase();
  if (typeof err !== "object") return String(err).toLowerCase();
  const e = err as WalletConnectErrorLike;
  const parts = [e.shortMessage, e.message, e.details, typeof e.name === "string" ? e.name : ""];
  if (e.cause) parts.push(haystack(e.cause));
  return parts.filter(Boolean).join(" ").toLowerCase();
}

/** The numeric/provider code, when there is one. */
function codeOf(err: unknown): number | string | undefined {
  if (err && typeof err === "object") {
    const e = err as WalletConnectErrorLike;
    if (typeof e.code === "number" || typeof e.code === "string") return e.code;
    if (e.cause) return codeOf(e.cause);
  }
  return undefined;
}

/**
 * Turn a wallet-connect rejection into a sentence a voter can act on.
 * Never returns "[object Object]" — that is the whole point.
 */
export function walletConnectErrorMessage(err: unknown): string {
  const code = codeOf(err);
  const text = haystack(err);

  // "wallet must has at least one account" — WalletConnect's SDK when the
  // wallet has no account authorised yet. This is the operator-reported case.
  if (text.includes("at least one account") || text.includes("no account")) {
    return INSTALL_HINT;
  }
  // EIP-1193 user rejection (4001) — the voter closed the prompt.
  if (code === 4001 || text.includes("user rejected") || text.includes("user denied")) {
    return "Connection request was rejected in your wallet. Click Connect Wallet to try again.";
  }
  // No connector / no provider at all (extension missing or disabled).
  if (text.includes("provider not found") || text.includes("no provider") || text.includes("not installed")) {
    return INSTALL_HINT;
  }
  if (text.includes("already connecting") || text.includes("already pending")) {
    return "A wallet connection is already in progress — confirm it in your wallet, then try again.";
  }
  if (text.includes("timeout") || text.includes("timed out") || text.includes("expired")) {
    return "The wallet connection timed out. Click Connect Wallet to try again.";
  }

  // Fall back to the most specific human string the error carries.
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === "object") {
    const e = err as WalletConnectErrorLike;
    const s = e.shortMessage || e.message;
    if (typeof s === "string" && s.trim() && s.trim() !== "[object Object]") return s.trim();
  }
  if (typeof err === "string" && err.trim()) return err.trim();
  return "Could not connect your wallet. Click Connect Wallet to try again.";
}

/**
 * True when an unhandled rejection looks like a wallet-connect failure we
 * should surface. Used by the global guard so unrelated rejections keep
 * their normal handling.
 */
export function isWalletConnectRejection(err: unknown): boolean {
  const code = codeOf(err);
  const text = haystack(err);
  if (text.includes("at least one account")) return true;
  if (text.includes("user rejected") || text.includes("user denied")) return true;
  if (text.includes("provider not found")) return true;
  if (code === 4001 && /wallet|account|connect/i.test(text)) return true;
  return false;
}
