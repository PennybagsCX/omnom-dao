// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  isWalletConnectRejection,
  walletConnectErrorMessage,
} from "@/lib/wallet-errors";

/**
 * Regression context (operator report 2026-12-25 08:30 ET): /vote threw a
 * Next.js dev Runtime Error whose message rendered as `[object Object]`
 * because RainbowKit's wallet-picker row calls `connectWallet(wallet)` with
 * no `.catch()`, and the connector rejection is a plain object
 * `{ code: 4001, message: "wallet must has at least one account" }`.
 */
describe("walletConnectErrorMessage", () => {
  it("turns the WalletConnect 'at least one account' object into a readable sentence", () => {
    const msg = walletConnectErrorMessage({
      code: 4001,
      message: "wallet must has at least one account",
    });
    expect(msg).toMatch(/no wallet account found/i);
    expect(msg).not.toContain("[object Object]");
  });

  it("explains a user rejection (4001 user rejected)", () => {
    expect(
      walletConnectErrorMessage({ code: 4001, message: "user rejected the request" }),
    ).toMatch(/rejected/i);
  });

  it("explains a missing provider", () => {
    expect(
      walletConnectErrorMessage({ message: "Provider not found" }),
    ).toMatch(/install a wallet/i);
  });

  it("explains a timeout", () => {
    expect(
      walletConnectErrorMessage({ message: "Connection timed out" }),
    ).toMatch(/timed out/i);
  });

  it("uses shortMessage when present", () => {
    expect(
      walletConnectErrorMessage({ shortMessage: "Could not connect to the wallet" }),
    ).toBe("Could not connect to the wallet");
  });

  it("falls back to a sensible message for unknown shapes", () => {
    expect(walletConnectErrorMessage({})).toMatch(/could not connect your wallet/i);
    expect(walletConnectErrorMessage(null)).toMatch(/could not connect your wallet/i);
    expect(walletConnectErrorMessage({ message: "[object Object]" })).toMatch(
      /could not connect your wallet/i,
    );
  });

  it("recognises the operator-reported rejection shape", () => {
    expect(
      isWalletConnectRejection({ code: 4001, message: "wallet must has at least one account" }),
    ).toBe(true);
    expect(isWalletConnectRejection(new TypeError("something unrelated"))).toBe(false);
  });
});
