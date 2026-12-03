/** Input validation shared by the MCP tools and the REST endpoints. */
import { PublicKey } from "@solana/web3.js";
import { z } from "zod";

export const asset = z.enum(["WTI", "GOLD", "COPPER", "SOL"]).describe("What the price risk is in");
export const direction = z
  .enum(["cost-rises", "value-falls"])
  .describe(
    "cost-rises: you buy it and a higher price hurts. value-falls: you hold it and a lower price hurts.",
  );
const unit = z
  .string()
  .min(1)
  .max(20)
  .describe(
    "Unit key for the asset. WTI: L (litres of diesel) or bbl. GOLD: g, oz. COPPER: kg, lb, t. SOL: SOL.",
  );
const quantity = z.number().positive().max(1e9).describe("How much, in `unit`");
const wallet = z
  .string()
  .refine((s) => {
    try {
      new PublicKey(s);
      return true;
    } catch {
      return false;
    }
  }, "not a valid Solana address")
  .describe("Solana devnet wallet address (base58)");

export const profileShape = {
  asset,
  quantity,
  unit,
  direction,
  horizon_days: z
    .number()
    .min(1)
    .max(365)
    .optional()
    .describe("Days the protection should last (default 30)"),
  hedge_ratio: z
    .number()
    .min(0.01)
    .max(5)
    .optional()
    .describe("WTI only: crude barrels per barrel of diesel burned. Default 1.0 is an assumption."),
};

export const quoteShape = {
  asset,
  quantity,
  unit,
  direction,
  coverage: z
    .number()
    .min(0.05)
    .max(1)
    .optional()
    .describe(
      "Share of the exposure to protect, 0.05 to 1 (default 1). Ignored if budget_usd is set.",
    ),
  budget_usd: z
    .number()
    .positive()
    .max(1e6)
    .optional()
    .describe("Spend at most this many mock USDC instead"),
  ladder: z
    .string()
    .max(60)
    .optional()
    .describe("Ladder key such as SOL@1765900000 (default: nearest live expiry)"),
};

export const buildShape = { ...quoteShape, buyer: wallet };
export const distributionShape = {
  asset,
  ladder: z.string().max(60).optional().describe("Ladder key (default: nearest live expiry)"),
};
export const listShape = { asset: asset.optional() };
export const positionsShape = { wallet };
export const settlementShape = {
  asset: asset.optional(),
  ladder: z.string().max(60).optional(),
};
export const perpShape = {
  asset,
  quantity,
  unit,
  direction,
  leverage: z.number().min(1).max(100).optional().describe("Perp leverage to evaluate (default 5)"),
  horizon_days: z.number().min(1).max(90).optional().describe("Days to hold (default 14)"),
};

export const objectOf = <T extends z.ZodRawShape>(shape: T) => z.object(shape).strict();
