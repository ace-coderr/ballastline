/**
 * An agent using Ballastline over MCP, paying with x402 on devnet.
 *
 *   tsx src/agent-demo.ts [--url https://<deployment>/mcp] [--asset SOL] [--payer demo-trader]
 *
 * Steps: list tools, call a free tool, call the paid quote_hedge WITHOUT payment (receives
 * the requirements), pay with a real devnet transfer, retry, and print the quote and the
 * on-chain settlement. The REST route is exercised the same way with --rest.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createPayment } from "../../apps/api/src/x402-client";
import type { PaymentRequired } from "../../apps/api/src/x402";
import { connection, keyFromEnvOrFile } from "./lib";

const arg = (n: string, d: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1]! : d;
};

async function main() {
  const url = arg("url", "http://localhost:3001/mcp");
  const asset = arg("asset", "SOL");
  const payer = keyFromEnvOrFile(arg("payer", "demo-trader"));
  const conn = connection();

  const client = new Client({ name: "agent-demo", version: "0.1.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  const tools = await client.listTools();
  console.log("tools:", tools.tools.map((t) => t.name).join(", "));

  const ladders = await client.callTool({ name: "list_ladders", arguments: { asset } });
  const lad = ladders.structuredContent as { noLiveLadder: boolean; ladders: { key: string }[] };
  console.log(
    "live ladders:",
    lad.noLiveLadder ? "none" : lad.ladders.map((l) => l.key).join(", "),
  );

  const args = { asset, quantity: 5, unit: "SOL", direction: "value-falls", coverage: 0.5 };
  const first = await client.callTool({ name: "quote_hedge", arguments: args });
  if (!first.isError || !(first.structuredContent as PaymentRequired | undefined)?.accepts) {
    console.log("unexpected first reply:", JSON.stringify(first).slice(0, 400));
    return;
  }
  const required = first.structuredContent as unknown as PaymentRequired;
  console.log(
    `payment required: ${Number(required.accepts[0]!.amount) / 1e6} mock USDC to ${required.accepts[0]!.payTo}`,
  );

  const payment = await createPayment(conn, payer, required);
  const paid = await client.callTool({
    name: "quote_hedge",
    arguments: args,
    _meta: { "x402/payment": payment },
  });
  if (paid.isError) {
    console.log("paid call failed:", JSON.stringify(paid).slice(0, 800));
    return;
  }
  const quote = paid.structuredContent as {
    tickets: unknown[];
    maxLossUsd: number;
    maxPayoutUsd: number;
    priceImpact: { max: number };
  };
  const receipt = (paid._meta as Record<string, { transaction: string; payer: string }>)[
    "x402/payment-response"
  ]!;
  console.log(
    `quote: ${quote.tickets.length} tickets, max loss $${quote.maxLossUsd.toFixed(2)}, max payout $${quote.maxPayoutUsd.toFixed(2)}, max price impact ${(quote.priceImpact.max * 100).toFixed(1)}%`,
  );
  console.log(`paid by ${receipt.payer}`);
  console.log(`settlement tx ${receipt.transaction}`);
  console.log(`  https://explorer.solana.com/tx/${receipt.transaction}?cluster=devnet`);
  await client.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
