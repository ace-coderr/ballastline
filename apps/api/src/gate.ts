/**
 * Pay-per-call gate shared by the REST endpoints and the MCP tools.
 *
 *   no payment      -> payment requirements
 *   bad payment     -> payment requirements with the reason
 *   good payment    -> run the work FIRST; take the money only if the work succeeded
 *
 * So a caller is never charged for a failed call (for example when no ladder is live).
 */
import type { Connection } from "@solana/web3.js";
import type { ApiConfig } from "./config";
import {
  paymentRequired,
  PaymentError,
  paymentsEnabled,
  settlePayment,
  verifyPayment,
  type PaymentPayload,
  type PaymentRequired,
  type ResourceInfo,
  type SettlementResponse,
} from "./x402";

export type Gated<T> =
  | { kind: "payment-required"; body: PaymentRequired }
  | { kind: "not-configured" }
  | { kind: "ok"; result: T; settlement: SettlementResponse };

export async function gated<T>(
  conn: Connection,
  cfg: ApiConfig,
  resource: ResourceInfo,
  payment: PaymentPayload | undefined,
  work: () => Promise<T>,
): Promise<Gated<T>> {
  if (!paymentsEnabled(cfg)) return { kind: "not-configured" };
  if (!payment) return { kind: "payment-required", body: paymentRequired(cfg, resource) };
  let verified;
  try {
    verified = await verifyPayment(conn, cfg, payment);
  } catch (e) {
    if (e instanceof PaymentError)
      return { kind: "payment-required", body: paymentRequired(cfg, resource, e.message) };
    throw e;
  }
  const result = await work(); // throws on failure: nothing has been charged yet
  try {
    const settlement = await settlePayment(conn, verified);
    return { kind: "ok", result, settlement };
  } catch (e) {
    if (e instanceof PaymentError)
      return {
        kind: "payment-required",
        body: paymentRequired(cfg, resource, `Settlement failed: ${e.message}`),
      };
    throw e;
  }
}
