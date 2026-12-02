import { PublicKey } from "@solana/web3.js";

/** Ballastline settler (devnet). Also in config/devnet.json. */
export const SETTLER_PROGRAM_ID = new PublicKey("CgUmirq6x7UarksmdamirY1x7JrVkcdKaFSwzNkT2Fh6");
/** PREDICT pm-AMM: same program id on devnet and mainnet. */
export const PM_AMM_PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
export const MPL_METADATA_PROGRAM_ID = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
/** Official pm-AMM devnet mock USDC (6 decimals). */
export const DEVNET_USDC_MINT = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
/** pm-AMM protocol DAO; its USDC account receives half of the 2% swap fee. */
export const PM_AMM_PROTOCOL_DAO = new PublicKey("4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph");
/** Key compiled into the settler as the only one allowed to register markets. */
export const MARKET_CREATOR = new PublicKey("5TcWbm5YGY7sB1hCuuswUhjKkG5Gxag3ERuxwBKoY1Gd");
/** Pyth sponsored push-oracle program (shard 0 feeds). */
export const PYTH_PUSH_ORACLE_PROGRAM_ID = new PublicKey(
  "pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT",
);

export const DEVNET_RPC = "https://api.devnet.solana.com";
export const MAINNET_RPC = "https://api.mainnet-beta.solana.com";

export const explorerTx = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
export const explorerAddress = (a: string) =>
  `https://explorer.solana.com/address/${a}?cluster=devnet`;
