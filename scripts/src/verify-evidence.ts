/**
 * Verify published evidence JSON against the hash stored on chain.
 *
 *   tsx src/verify-evidence.ts <evidence.json> [market]
 *
 * With no market argument the market address is taken from the file's name.
 */
import { PublicKey } from "@solana/web3.js";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import {
  fetchSettlement,
  hashEvidence,
  verifyEvidence,
  type EvidenceSnapshot,
} from "@ballastline/engine";
import { connection } from "./lib";

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error("usage: verify-evidence.ts <file> [market]");
  const json = readFileSync(file, "utf8");
  const market = new PublicKey(process.argv[3] ?? basename(file, ".json"));
  const s = await fetchSettlement(connection(), market);
  if (!s) throw new Error("no settlement on chain for that market");
  const local = hashEvidence(JSON.parse(json) as EvidenceSnapshot).hashHex;
  const ok = verifyEvidence(json, s.evidenceHashHex);
  console.log(`on-chain hash : ${s.evidenceHashHex}`);
  console.log(`recomputed    : ${local}`);
  console.log(ok ? "MATCH" : "MISMATCH");
  if (!ok) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
