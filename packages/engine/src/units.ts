/**
 * Fixed-point helpers. All on-chain amounts are bigint "raw" integers; human
 * amounts are decimal strings. Floats are never used to move money.
 */

/** Mock USDC on devnet and real USDC both use 6 decimals. */
export const USDC_DECIMALS = 6;

/** pm-AMM charges 2% on the USDC leg of every USDC <-> YES/NO swap. */
export const PM_AMM_SWAP_FEE_BPS = 200n;

const BPS = 10_000n;

/** Parse a non-negative decimal string ("12.5") into raw integer units. */
export function parseUnits(value: string, decimals: number): bigint {
  const s = value.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) {
    throw new RangeError(`Not a non-negative decimal number: "${value}"`);
  }
  const [whole = "0", frac = ""] = s.split(".");
  if (frac.length > decimals) {
    throw new RangeError(`"${value}" has more than ${decimals} decimal places`);
  }
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
}

/** Format raw integer units as a plain decimal string with trailing zeros trimmed. */
export function formatUnits(raw: bigint, decimals: number): string {
  if (raw < 0n) return `-${formatUnits(-raw, decimals)}`;
  const base = 10n ** BigInt(decimals);
  const whole = raw / base;
  const frac = (raw % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

export const usdcToRaw = (human: string): bigint => parseUnits(human, USDC_DECIMALS);
export const rawToUsdc = (raw: bigint): string => formatUnits(raw, USDC_DECIMALS);

/** Amount that reaches the curve after pm-AMM's 2% fee on a buy (rounded down). */
export function amountAfterBuyFee(grossRaw: bigint): bigint {
  if (grossRaw < 0n) throw new RangeError("amount must be non-negative");
  return (grossRaw * (BPS - PM_AMM_SWAP_FEE_BPS)) / BPS;
}
