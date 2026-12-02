/** Instruction builders and readers for the settlement phase (propose -> finalize). */
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  PublicKey,
  SystemProgram,
  type Connection,
  type TransactionInstruction,
} from "@solana/web3.js";
import { BN } from "./anchor";
import { PM_AMM_PROGRAM_ID } from "./constants";
import {
  bondVaultPda,
  fetchMarketRules,
  rulesPda,
  settlementPda,
  settlerAuthorityPda,
  settlerProgram,
  type Outcome,
} from "./settler";

type MethodMap = Record<
  string,
  (...a: unknown[]) => {
    accountsPartial: (a: object) => { instruction: () => Promise<TransactionInstruction> };
  }
>;
const methodsOf = (conn: Connection, payer?: PublicKey) =>
  settlerProgram(conn, payer).methods as unknown as MethodMap;

const outcomeArg = (o: Outcome) => (o === "yes" ? { yes: {} } : { no: {} });
const ata = (mint: PublicKey, owner: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true);

export type SettlementStatus = "proposed" | "disputed" | "finalized" | "escalated";

export interface SettlementView {
  pmMarket: PublicKey;
  proposer: PublicKey;
  outcome: Outcome;
  priceAE6: bigint;
  priceBE6: bigint;
  sourcesAgree: boolean;
  sourcesFresh: boolean;
  evidenceHashHex: string;
  proposedAt: number;
  disputer: PublicKey | null;
  counterOutcome: Outcome | null;
  counterEvidenceHashHex: string | null;
  disputedAt: number;
  status: SettlementStatus;
}

const only = (o: object) => Object.keys(o)[0] ?? "";
const hex = (a: number[]) => Buffer.from(a).toString("hex");

export async function fetchSettlement(
  conn: Connection,
  pmMarket: PublicKey,
): Promise<SettlementView | null> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const s: any = await (settlerProgram(conn).account as any).settlement.fetchNullable(
    settlementPda(pmMarket),
  );
  return s ? toSettlementView(s) : null;
}

export interface SettlementSlot {
  settlement: SettlementView | null;
  /** An account exists but is in an older layout this client cannot decode. */
  legacy: boolean;
  bondVaultRaw: bigint;
}

/** Settlements and bond-vault balances for many markets in two RPC calls per 100 markets. */
export async function fetchSettlementSlots(
  conn: Connection,
  markets: PublicKey[],
): Promise<SettlementSlot[]> {
  const coder = settlerProgram(conn).coder.accounts;
  const out: SettlementSlot[] = [];
  for (let i = 0; i < markets.length; i += 100) {
    const chunk = markets.slice(i, i + 100);
    const [sInfos, vInfos] = await Promise.all([
      conn.getMultipleAccountsInfo(chunk.map(settlementPda)),
      conn.getMultipleAccountsInfo(chunk.map(bondVaultPda)),
    ]);
    chunk.forEach((_, j) => {
      const info = sInfos[j];
      const vault = vInfos[j];
      const bondVaultRaw =
        vault && vault.data.length >= 72 ? Buffer.from(vault.data).readBigUInt64LE(64) : 0n;
      if (!info || info.data.length === 0) {
        out.push({ settlement: null, legacy: false, bondVaultRaw });
        return;
      }
      try {
        out.push({
          settlement: toSettlementView(coder.decode("settlement", Buffer.from(info.data))),
          legacy: false,
          bondVaultRaw,
        });
      } catch {
        out.push({ settlement: null, legacy: true, bondVaultRaw });
      }
    });
  }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toSettlementView(s: any): SettlementView {
  return {
    pmMarket: s.pmMarket,
    proposer: s.proposer,
    outcome: only(s.outcome) as Outcome,
    priceAE6: BigInt(s.priceAE6.toString()),
    priceBE6: BigInt(s.priceBE6.toString()),
    sourcesAgree: s.sourcesAgree,
    sourcesFresh: s.sourcesFresh,
    evidenceHashHex: hex(s.evidenceHash),
    proposedAt: Number(s.proposedAt.toString()),
    disputer: s.disputer ?? null,
    counterOutcome: s.counterOutcome ? (only(s.counterOutcome) as Outcome) : null,
    counterEvidenceHashHex: s.counterEvidenceHash ? hex(s.counterEvidenceHash) : null,
    disputedAt: Number(s.disputedAt.toString()),
    status: only(s.status).toLowerCase() as SettlementStatus,
  };
}

export async function buildProposeIx(
  conn: Connection,
  p: {
    proposer: PublicKey;
    pmMarket: PublicKey;
    collateralMint: PublicKey;
    outcome: Outcome;
    priceAE6: bigint;
    priceBE6: bigint;
    /** Both sources counted under the freshness policy. False disables auto-finalize. */
    sourcesFresh: boolean;
    evidenceHash: Uint8Array;
  },
): Promise<TransactionInstruction> {
  return methodsOf(conn, p.proposer).propose!(
    outcomeArg(p.outcome),
    new BN(p.priceAE6.toString()),
    new BN(p.priceBE6.toString()),
    p.sourcesFresh,
    Array.from(p.evidenceHash),
  )
    .accountsPartial({
      proposer: p.proposer,
      rules: rulesPda(p.pmMarket),
      pmMarket: p.pmMarket,
      authority: settlerAuthorityPda(),
      collateralMint: p.collateralMint,
      settlement: settlementPda(p.pmMarket),
      bondVault: bondVaultPda(p.pmMarket),
      proposerToken: ata(p.collateralMint, p.proposer),
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .instruction();
}

export async function buildDisputeIx(
  conn: Connection,
  p: {
    disputer: PublicKey;
    pmMarket: PublicKey;
    collateralMint: PublicKey;
    counterOutcome: Outcome;
    counterEvidenceHash: Uint8Array;
  },
): Promise<TransactionInstruction> {
  return methodsOf(conn, p.disputer).dispute!(
    outcomeArg(p.counterOutcome),
    Array.from(p.counterEvidenceHash),
  )
    .accountsPartial({
      disputer: p.disputer,
      rules: rulesPda(p.pmMarket),
      settlement: settlementPda(p.pmMarket),
      bondVault: bondVaultPda(p.pmMarket),
      disputerToken: ata(p.collateralMint, p.disputer),
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
}

export async function buildFinalizeIx(
  conn: Connection,
  p: { caller: PublicKey; pmMarket: PublicKey },
): Promise<TransactionInstruction> {
  const rules = await fetchMarketRules(conn, p.pmMarket);
  const settlement = await fetchSettlement(conn, p.pmMarket);
  if (!rules || !settlement) throw new Error("No proposal to finalize for this market");
  return methodsOf(conn, p.caller).finalize!()
    .accountsPartial({
      caller: p.caller,
      rules: rulesPda(p.pmMarket),
      settlement: settlementPda(p.pmMarket),
      pmMarket: p.pmMarket,
      authority: settlerAuthorityPda(),
      bondVault: bondVaultPda(p.pmMarket),
      proposerToken: ata(rules.collateralMint, settlement.proposer),
      tokenProgram: TOKEN_PROGRAM_ID,
      pmAmmProgram: PM_AMM_PROGRAM_ID,
    })
    .instruction();
}

export async function buildEscalateIx(
  conn: Connection,
  p: {
    resolverA: PublicKey;
    resolverB: PublicKey;
    pmMarket: PublicKey;
    outcome: Outcome;
  },
): Promise<TransactionInstruction> {
  const rules = await fetchMarketRules(conn, p.pmMarket);
  const settlement = await fetchSettlement(conn, p.pmMarket);
  if (!rules || !settlement) throw new Error("No proposal to escalate for this market");
  return methodsOf(conn, p.resolverA).escalateResolve!(outcomeArg(p.outcome))
    .accountsPartial({
      resolverA: p.resolverA,
      resolverB: p.resolverB,
      rules: rulesPda(p.pmMarket),
      settlement: settlementPda(p.pmMarket),
      pmMarket: p.pmMarket,
      authority: settlerAuthorityPda(),
      bondVault: bondVaultPda(p.pmMarket),
      proposerToken: ata(rules.collateralMint, settlement.proposer),
      disputerToken: settlement.disputer ? ata(rules.collateralMint, settlement.disputer) : null,
      tokenProgram: TOKEN_PROGRAM_ID,
      pmAmmProgram: PM_AMM_PROGRAM_ID,
    })
    .instruction();
}
