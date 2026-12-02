import anchorCore from "@anchor-lang/core";
import type { Idl } from "@anchor-lang/core";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  Connection,
  PublicKey,
  SystemProgram,
  SYSVAR_RENT_PUBKEY,
  type TransactionInstruction,
} from "@solana/web3.js";
import settlerIdl from "../../../../idls/settler.json";
import { MPL_METADATA_PROGRAM_ID, PM_AMM_PROGRAM_ID, SETTLER_PROGRAM_ID } from "./constants";

// @anchor-lang/core is CommonJS; take its exports from the default import so
// this module also loads under plain Node ESM (tsx, scripts).
const { AnchorProvider, BN, Program } = anchorCore;

export type Comparator = "above" | "below";
export type SourceKind = "phoenixMark" | "phoenixIndex" | "pythPush";
export type Outcome = "yes" | "no";

const enc = new TextEncoder();
const u64le = (n: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
};

// --- PDAs ---------------------------------------------------------------------

export const settlerAuthorityPda = () =>
  PublicKey.findProgramAddressSync([enc.encode("authority")], SETTLER_PROGRAM_ID)[0];
export const rulesPda = (pmMarket: PublicKey) =>
  PublicKey.findProgramAddressSync(
    [enc.encode("rules"), pmMarket.toBuffer()],
    SETTLER_PROGRAM_ID,
  )[0];
export const settlementPda = (pmMarket: PublicKey) =>
  PublicKey.findProgramAddressSync(
    [enc.encode("settlement"), pmMarket.toBuffer()],
    SETTLER_PROGRAM_ID,
  )[0];
export const bondVaultPda = (pmMarket: PublicKey) =>
  PublicKey.findProgramAddressSync(
    [enc.encode("bond_vault"), pmMarket.toBuffer()],
    SETTLER_PROGRAM_ID,
  )[0];

export const pmMarketPda = (marketId: bigint) =>
  PublicKey.findProgramAddressSync([enc.encode("market"), u64le(marketId)], PM_AMM_PROGRAM_ID)[0];
export const pmYesMint = (market: PublicKey) =>
  PublicKey.findProgramAddressSync(
    [enc.encode("yes_mint"), market.toBuffer()],
    PM_AMM_PROGRAM_ID,
  )[0];
export const pmNoMint = (market: PublicKey) =>
  PublicKey.findProgramAddressSync(
    [enc.encode("no_mint"), market.toBuffer()],
    PM_AMM_PROGRAM_ID,
  )[0];
export const pmVault = (market: PublicKey) =>
  PublicKey.findProgramAddressSync([enc.encode("vault"), market.toBuffer()], PM_AMM_PROGRAM_ID)[0];
export const metadataPda = (mint: PublicKey) =>
  PublicKey.findProgramAddressSync(
    [enc.encode("metadata"), MPL_METADATA_PROGRAM_ID.toBuffer(), mint.toBuffer()],
    MPL_METADATA_PROGRAM_ID,
  )[0];

// --- Program handle -----------------------------------------------------------

const readOnlyWallet = (publicKey: PublicKey) => ({
  publicKey,
  signTransaction: () => Promise.reject(new Error("read-only wallet")),
  signAllTransactions: () => Promise.reject(new Error("read-only wallet")),
});

export function settlerProgram(connection: Connection, payer?: PublicKey) {
  const provider = new AnchorProvider(connection, readOnlyWallet(payer ?? PublicKey.default), {
    commitment: "confirmed",
  });
  return new Program(settlerIdl as Idl, provider);
}

// --- register_market -----------------------------------------------------------

export interface RegisterMarketParams {
  marketId: bigint;
  /** Unix seconds; pm-AMM requires 5 minutes to 30 days from now. */
  endTs: number;
  name: string;
  /** 0 = pm-AMM default 50/50; otherwise YES price in bps. */
  initialPriceBps: number;
  underlying: string;
  /** Strike scaled by 1e6. */
  strikeE6: bigint;
  comparator: Comparator;
  sources: SourceKind[];
  toleranceBps: number;
  disputeWindowSecs: number;
  bondAmountRaw: bigint;
  resolverSet: [PublicKey, PublicKey, PublicKey];
  collateralMint: PublicKey;
  creator: PublicKey;
}

const variant = (name: string) => ({ [name]: {} });

export function encodeUnderlying(symbol: string): number[] {
  if (!/^[\x21-\x7e]{1,16}$/.test(symbol))
    throw new RangeError(`bad underlying symbol "${symbol}"`);
  const out = new Array<number>(16).fill(0);
  for (let i = 0; i < symbol.length; i++) out[i] = symbol.charCodeAt(i);
  return out;
}

export async function buildRegisterMarketIx(
  connection: Connection,
  p: RegisterMarketParams,
): Promise<TransactionInstruction> {
  const program = settlerProgram(connection, p.creator);
  const market = pmMarketPda(p.marketId);
  const yes = pmYesMint(market);
  const no = pmNoMint(market);
  // The IDL is loaded as plain JSON, so Anchor's typed method map is not available.
  const methods = program.methods as unknown as Record<
    string,
    (...args: unknown[]) => {
      accountsPartial: (accounts: object) => { instruction: () => Promise<TransactionInstruction> };
    }
  >;
  return methods.registerMarket!({
    marketId: new BN(p.marketId.toString()),
    endTs: new BN(p.endTs),
    name: p.name,
    initialPriceBps: p.initialPriceBps,
    underlying: encodeUnderlying(p.underlying),
    strikeE6: new BN(p.strikeE6.toString()),
    comparator: variant(p.comparator),
    sources: p.sources.map(variant),
    toleranceBps: p.toleranceBps,
    disputeWindowSecs: new BN(p.disputeWindowSecs),
    bondAmount: new BN(p.bondAmountRaw.toString()),
    resolverSet: p.resolverSet,
  })
    .accountsPartial({
      creator: p.creator,
      authority: settlerAuthorityPda(),
      market,
      collateralMint: p.collateralMint,
      yesMint: yes,
      noMint: no,
      vault: pmVault(market),
      yesMetadata: metadataPda(yes),
      noMetadata: metadataPda(no),
      rules: rulesPda(market),
      tokenMetadataProgram: MPL_METADATA_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
      tokenProgram: TOKEN_PROGRAM_ID,
      rent: SYSVAR_RENT_PUBKEY,
      pmAmmProgram: PM_AMM_PROGRAM_ID,
    })
    .instruction();
}

// --- Readers ---------------------------------------------------------------------

export interface MarketRulesView {
  pmMarket: PublicKey;
  collateralMint: PublicKey;
  underlying: string;
  strikeE6: bigint;
  comparator: Comparator;
  expiryTs: number;
  sources: SourceKind[];
  sameVenueOnly: boolean;
  toleranceBps: number;
  disputeWindowSecs: number;
  bondAmountRaw: bigint;
  resolverSet: PublicKey[];
}

const only = (o: object): string => Object.keys(o)[0] ?? "";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toRulesView(r: any): MarketRulesView {
  const sym = Buffer.from(r.underlying as number[]);
  const end = sym.indexOf(0);
  return {
    pmMarket: r.pmMarket,
    collateralMint: r.collateralMint,
    underlying: sym.subarray(0, end < 0 ? 16 : end).toString("ascii"),
    strikeE6: BigInt(r.strikeE6.toString()),
    comparator: only(r.comparator) as Comparator,
    expiryTs: Number(r.expiryTs.toString()),
    sources: (r.sources as object[]).map(only) as SourceKind[],
    sameVenueOnly: r.sameVenueOnly,
    toleranceBps: r.toleranceBps,
    disputeWindowSecs: Number(r.disputeWindowSecs.toString()),
    bondAmountRaw: BigInt(r.bondAmount.toString()),
    resolverSet: r.resolverSet,
  };
}

export async function fetchMarketRules(
  connection: Connection,
  pmMarket: PublicKey,
): Promise<MarketRulesView | null> {
  const program = settlerProgram(connection);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const r: any = await (program.account as any).marketRules.fetchNullable(rulesPda(pmMarket));
  return r ? toRulesView(r) : null;
}

/** Every Ballastline market registered with the settler (discovered on chain, no registry file). */
export async function listMarketRules(connection: Connection): Promise<MarketRulesView[]> {
  const program = settlerProgram(connection);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const all: any[] = await (program.account as any).marketRules.all();
  return all.map((a) => toRulesView(a.account));
}

export const SETTLER_IDL = settlerIdl;
