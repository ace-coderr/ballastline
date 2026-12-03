/** Deployment settings, all from environment variables. Nothing secret is ever in the repo. */
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { DEVNET_RPC } from "@ballastline/engine";

/** Public wallet that receives quote payments (the liquidity wallet; devnet only). */
const DEFAULT_PAY_TO = "7rCkU1PMPBqVppenFBChYyxBd7JDZciPqZyQtvhNskwY";

/** Origins allowed to call the API from a browser (agents calling server-side are unaffected). */
const DEFAULT_ORIGINS = ["https://ace-coderr.github.io", "http://localhost:5173"];

export interface ApiConfig {
  rpc: string;
  /** Signs only as fee payer for x402 payments. Holds a little devnet SOL and nothing else. */
  feePayer: Keypair | null;
  payTo: PublicKey;
  /** Price of one paid call in raw mock USDC (6 decimals). */
  priceRaw: bigint;
  origins: string[];
}

function parseKey(raw: string): Keypair {
  const bytes = JSON.parse(raw) as number[];
  if (!Array.isArray(bytes) || bytes.length !== 64)
    throw new Error("API_FEE_PAYER_KEY must be a 64-number JSON array");
  return Keypair.fromSecretKey(Uint8Array.from(bytes));
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const key = env.API_FEE_PAYER_KEY?.trim();
  return {
    rpc: env.DEVNET_RPC_URL?.trim() || DEVNET_RPC,
    feePayer: key ? parseKey(key) : null,
    payTo: new PublicKey(env.X402_PAY_TO?.trim() || DEFAULT_PAY_TO),
    priceRaw: BigInt(env.X402_PRICE_RAW?.trim() || "10000"),
    origins: env.ALLOWED_ORIGINS
      ? env.ALLOWED_ORIGINS.split(",").map((s) => s.trim())
      : DEFAULT_ORIGINS,
  };
}

let conn: Connection | undefined;
export function connectionFor(cfg: ApiConfig): Connection {
  conn ??= new Connection(cfg.rpc, { commitment: "confirmed" });
  return conn;
}
