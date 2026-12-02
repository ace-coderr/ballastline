/** Print every registered market with its state and the given wallet's LP position. */
import {
  fetchLpPosition,
  fetchPmMarket,
  fetchSettlement,
  listMarketRules,
  rawToUsdc,
  yesPrice,
} from "@ballastline/engine";
import { connection, keyFromEnvOrFile } from "./lib";

async function main() {
  const conn = connection();
  const lp = keyFromEnvOrFile(process.argv[2] ?? "deployer");
  const now = Math.floor(Date.now() / 1000);
  const rules = await listMarketRules(conn);
  rules.sort((a, b) => a.expiryTs - b.expiryTs);
  for (const r of rules) {
    const st = await fetchPmMarket(conn, r.pmMarket);
    if (!st) continue;
    const pos = await fetchLpPosition(conn, r.pmMarket, lp.publicKey);
    // Settlements created before the freshness flag use an older layout we cannot decode.
    const s = await fetchSettlement(conn, r.pmMarket).catch(() => null);
    console.log(
      [
        r.pmMarket.toBase58().slice(0, 8),
        `${r.underlying}>=${Number(r.strikeE6) / 1e6}`,
        `ends ${st.endTs - now >= 0 ? `in ${st.endTs - now}s` : `${now - st.endTs}s ago`}`,
        `yes ${(yesPrice(st) * 100).toFixed(1)}%`,
        `lp ${pos ? `${pos.shares} sh / $${rawToUsdc(pos.collateralDeposited)}` : "none"}`,
        `resolved=${st.resolved}`,
        `settlement=${s?.status ?? "-"}`,
      ].join("  "),
    );
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
