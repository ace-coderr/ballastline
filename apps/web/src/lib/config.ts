import { Connection, PublicKey } from "@solana/web3.js";
import { DEVNET_RPC } from "@ballastline/engine";
import { resilientFetch } from "./rpc";

/** Everything the app needs to know about the deployment. Public values only. */
export const CONFIG = {
  cluster: "devnet" as const,
  /** Public devnet endpoint: the fallback. Reads and sends go through the proxy first. */
  publicRpc: DEVNET_RPC,
  /** Order of endpoints tried for every request. No provider keys are in the browser. */
  rpcEndpoints: [
    ...((import.meta.env.VITE_DEVNET_RPC as string | undefined)
      ? [import.meta.env.VITE_DEVNET_RPC as string]
      : []),
    `${(import.meta.env.VITE_API_URL as string | undefined) || "https://ballastline-api.vercel.app"}/api/rpc`,
    DEVNET_RPC,
  ],
  /**
   * Public wallet used ONLY to simulate quotes when the visitor has no mock USDC yet.
   * It never signs anything in the browser; simulation runs with signature checks off.
   */
  quoter: new PublicKey("7rCkU1PMPBqVppenFBChYyxBd7JDZciPqZyQtvhNskwY"),
  /** Agent layer (MCP server and x402 pay-per-quote), deployed on Vercel. */
  api: (import.meta.env.VITE_API_URL as string | undefined) || "https://ballastline-api.vercel.app",
  repo: "https://github.com/ace-coderr/ballastline",
  repoRaw: "https://raw.githubusercontent.com/ace-coderr/ballastline/main",
  /** Settlement evidence published by the settle workflow. */
  evidenceBase: "https://raw.githubusercontent.com/ace-coderr/ballastline/evidence",
  faucet: "https://pm-amm-devnet.vercel.app/api/faucet",
  solFaucet: "https://faucet.solana.com",
  /** Sourced figures shown on the home page (see components/Citations). */
  mockUsdcMint: "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ",
} as const;

let shared: Connection | undefined;
/** Connection options shared by the wallet provider and the app: resilient fetch, no websockets needed. */
const sharedConfig = {
  commitment: "confirmed" as const,
  disableRetryOnRateLimit: true,
  // One fetcher for the whole app, so its concurrency limit and backoff apply to every request.
  fetch: resilientFetch({ endpoints: [...CONFIG.rpcEndpoints] }),
};
export const connectionConfig = () => sharedConfig;
export function getConnection(): Connection {
  shared ??= new Connection(CONFIG.rpcEndpoints[0]!, connectionConfig());
  return shared;
}
