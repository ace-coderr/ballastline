/** Data and actions for the Settlement Court page. */
import { phoenix } from "./phoenix";
import {
  ComputeBudgetProgram,
  TransactionMessage,
  VersionedTransaction,
  type Connection,
  type PublicKey,
  type TransactionInstruction,
} from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  buildDisputeIx,
  buildFinalizeIx,
  buildProposeIx,
  canonicalJson,
  collectEvidence,
  DEVNET_USDC_MINT,
  fetchPmMarkets,
  fetchSettlementSlots,
  listMarketRules,
  sha256Text,
  tokenBalance,
  verifyEvidence,
  type CollectedEvidence,
  type EvidenceSnapshot,
  type MarketRulesView,
  type Outcome,
  type PmMarketState,
  type SettlementView,
} from "@ballastline/engine";
import { CONFIG } from "./config";
import { confirmSignature, type SigningWallet } from "./hedge";

export interface CourtMarket {
  rules: MarketRulesView;
  state: PmMarketState;
  settlement: SettlementView | null;
  /** True when a settlement account exists but is in an older layout this app cannot read. */
  legacySettlement: boolean;
  bondVaultRaw: bigint;
}

export async function loadCourt(conn: Connection, maxAgeSecs = 24 * 3600): Promise<CourtMarket[]> {
  const now = Math.floor(Date.now() / 1000);
  const rules = (await listMarketRules(conn)).filter((r) => r.expiryTs > now - maxAgeSecs);
  const addrs = rules.map((r) => r.pmMarket);
  // Three batched RPC reads in total, however many markets there are.
  const [states, slots] = await Promise.all([
    fetchPmMarkets(conn, addrs),
    fetchSettlementSlots(conn, addrs),
  ]);
  const rows: CourtMarket[] = [];
  rules.forEach((r, i) => {
    const state = states[i];
    if (!state || state.lZero <= 0) return;
    const slot = slots[i]!;
    rows.push({
      rules: r,
      state,
      settlement: slot.settlement,
      legacySettlement: slot.legacy,
      bondVaultRaw: slot.bondVaultRaw,
    });
  });
  return rows.sort((a, b) => b.rules.expiryTs - a.rules.expiryTs);
}

export type CourtStatus =
  | "trading"
  | "awaiting-proposal"
  | "dispute-window"
  | "ready-to-finalize"
  | "needs-resolvers"
  | "disputed"
  | "resolved"
  | "legacy";

export function courtStatus(m: CourtMarket, now: number): CourtStatus {
  if (m.state.resolved) return "resolved";
  if (m.legacySettlement) return "legacy";
  if (now < m.rules.expiryTs) return "trading";
  const s = m.settlement;
  if (!s) return "awaiting-proposal";
  if (s.status === "disputed") return "disputed";
  if (s.status === "proposed") {
    if (!s.sourcesAgree || !s.sourcesFresh) return "needs-resolvers";
    return now < s.proposedAt + m.rules.disputeWindowSecs ? "dispute-window" : "ready-to-finalize";
  }
  return "resolved";
}

export interface PublishedEvidence {
  snapshot: EvidenceSnapshot;
  json: string;
  /** True when the JSON hashes to the value stored on chain. */
  matchesChain: boolean;
}

/** Fetch the evidence JSON the settle workflow published and check it against the on-chain hash. */
export async function fetchEvidence(m: CourtMarket): Promise<PublishedEvidence | null> {
  if (!m.settlement) return null;
  const res = await fetch(`${CONFIG.evidenceBase}/${m.rules.pmMarket.toBase58()}.json`).catch(
    () => null,
  );
  if (!res || !res.ok) return null;
  const json = await res.text();
  try {
    return {
      snapshot: JSON.parse(json) as EvidenceSnapshot,
      json,
      matchesChain: verifyEvidence(json, m.settlement.evidenceHashHex),
    };
  } catch {
    return null;
  }
}

async function sendIx(
  conn: Connection,
  wallet: SigningWallet,
  ix: TransactionInstruction,
  computeUnits = 400_000,
): Promise<string> {
  const { blockhash } = await conn.getLatestBlockhash();
  const msg = new TransactionMessage({
    payerKey: wallet.publicKey,
    recentBlockhash: blockhash,
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: computeUnits }), ix],
  }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  if (!wallet.signTransaction) throw new Error("This wallet cannot sign transactions.");
  const signed = await wallet.signTransaction(tx);
  const sig = await conn.sendRawTransaction(signed.serialize(), { maxRetries: 3 });
  await confirmSignature(conn, sig);
  return sig;
}

export async function gatherEvidence(conn: Connection, m: CourtMarket): Promise<CollectedEvidence> {
  return collectEvidence({
    conn,
    phoenix: phoenix(),
    market: m.rules.pmMarket,
    rules: m.rules,
  });
}

export async function actPropose(
  conn: Connection,
  wallet: SigningWallet,
  m: CourtMarket,
  ev: CollectedEvidence,
) {
  const ix = await buildProposeIx(conn, {
    proposer: wallet.publicKey,
    pmMarket: m.rules.pmMarket,
    collateralMint: m.rules.collateralMint,
    outcome: ev.outcome,
    priceAE6: ev.priceAE6,
    priceBE6: ev.priceBE6,
    sourcesFresh: ev.sourcesFresh,
    evidenceHash: ev.hashed.hash,
  });
  return sendIx(conn, wallet, ix);
}

export async function actDispute(
  conn: Connection,
  wallet: SigningWallet,
  m: CourtMarket,
  counter: Outcome,
  reason: string,
) {
  const doc = canonicalJson({
    version: 1,
    kind: "dispute",
    market: m.rules.pmMarket.toBase58(),
    claim: counter,
    disputer: wallet.publicKey.toBase58(),
    reason,
  });
  const ix = await buildDisputeIx(conn, {
    disputer: wallet.publicKey,
    pmMarket: m.rules.pmMarket,
    collateralMint: m.rules.collateralMint,
    counterOutcome: counter,
    counterEvidenceHash: sha256Text(doc),
  });
  return { sig: await sendIx(conn, wallet, ix), doc };
}

export async function actFinalize(conn: Connection, wallet: SigningWallet, m: CourtMarket) {
  const ix = await buildFinalizeIx(conn, { caller: wallet.publicKey, pmMarket: m.rules.pmMarket });
  return sendIx(conn, wallet, ix);
}

export async function usdcRaw(conn: Connection, owner: PublicKey): Promise<bigint> {
  return tokenBalance(conn, getAssociatedTokenAddressSync(DEVNET_USDC_MINT, owner, true));
}
