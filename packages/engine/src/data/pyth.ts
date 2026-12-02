/**
 * Pyth sponsored push-oracle accounts, read over plain RPC. We do not use
 * Hermes (needs a key since Aug 2026) and do not use the receiver SDK
 * (breaks under current Node). Layout: PriceUpdateV2.
 */
import { PublicKey, type Connection } from "@solana/web3.js";
import { PYTH_PUSH_ORACLE_PROGRAM_ID } from "../chain/constants";
import type { Sourced } from "./sourced";

/** Feed ids (hex, no 0x). Only feeds verified fresh on 2026-12-02 are listed. */
export const PYTH_FEED_ID = {
  SOL: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
  GOLD: "765d2ba906dbc32ca17cc11f5310a89e9ee1f6420508c63861f2f8ba4ee34bb2",
} as const;

export function pythPushAccount(feedIdHex: string, shard = 0): PublicKey {
  const s = Buffer.alloc(2);
  s.writeUInt16LE(shard);
  return PublicKey.findProgramAddressSync(
    [s, Buffer.from(feedIdHex, "hex")],
    PYTH_PUSH_ORACLE_PROGRAM_ID,
  )[0];
}

export interface PythPrice {
  price: number;
  conf: number;
  publishTime: number;
  fullyVerified: boolean;
}

export function decodePriceUpdateV2(data: Buffer): PythPrice {
  let o = 8 + 32; // discriminator + write authority
  const tag = data[o];
  if (tag === undefined) throw new Error("Pyth account too short");
  const fullyVerified = tag === 1;
  o += tag === 0 ? 2 : 1; // Partial { num_signatures } vs Full
  o += 32; // feed id
  const price = data.readBigInt64LE(o);
  o += 8;
  const conf = data.readBigUInt64LE(o);
  o += 8;
  const expo = data.readInt32LE(o);
  o += 4;
  const publishTime = Number(data.readBigInt64LE(o));
  const scale = 10 ** expo;
  return { price: Number(price) * scale, conf: Number(conf) * scale, publishTime, fullyVerified };
}

/** Max age before a Pyth read is flagged stale. */
export const PYTH_MAX_AGE_SECS = 120;

export async function readPyth(
  connection: Connection,
  symbol: keyof typeof PYTH_FEED_ID,
  now: () => Date = () => new Date(),
): Promise<Sourced<number>> {
  const account = pythPushAccount(PYTH_FEED_ID[symbol]);
  const info = await connection.getAccountInfo(account);
  if (!info) throw new Error(`Pyth push account ${account.toBase58()} not found`);
  const p = decodePriceUpdateV2(Buffer.from(info.data));
  if (!p.fullyVerified) throw new Error("Pyth price is not fully verified");
  const fetched = now();
  const age = fetched.getTime() / 1000 - p.publishTime;
  return {
    value: p.price,
    source: `Pyth ${symbol}/USD push oracle`,
    url: `https://explorer.solana.com/address/${account.toBase58()}`,
    fetchedAt: fetched.toISOString(),
    asOf: new Date(p.publishTime * 1000).toISOString(),
    ...(age > PYTH_MAX_AGE_SECS ? { stale: true } : {}),
  };
}
