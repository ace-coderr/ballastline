# Agent layer: MCP and x402

Live at `https://ballastline-api.vercel.app`. Devnet only; payments are mock USDC.

## Connect

MCP (streamable HTTP, stateless, no sign-in): `POST https://ballastline-api.vercel.app/mcp`.

For clients that only speak stdio (any MCP-compatible client):

```json
{
  "mcpServers": {
    "ballastline": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://ballastline-api.vercel.app/mcp"]
    }
  }
}
```

## Tools

| Tool                    | Cost           | Returns                                                                                              |
| ----------------------- | -------------- | ---------------------------------------------------------------------------------------------------- |
| `profile_exposure`      | free           | Market units, USD at the live price, typical swing from real daily history, basis-risk note          |
| `list_ladders`          | free           | Live ladders with each strike's implied chance and pool depth; says when none is live                |
| `quote_hedge`           | 0.01 mock USDC | Tickets, exact on-chain cost (the maximum loss), payout, price impact, payoff table, size suggestion |
| `implied_distribution`  | 0.01 mock USDC | Probability per price band at expiry, median, live spot                                              |
| `build_hedge_tx`        | free           | Unsigned base64 v0 transactions for a buyer wallet; never signs or sends                             |
| `get_positions`         | free           | A wallet's tickets with mark-to-market and claimable winnings                                        |
| `get_settlement_status` | free           | Settlement phase, both price sources, freshness, evidence hash                                       |
| `compare_with_perp`     | free           | Phoenix perp liquidation price, funding, historical liquidation frequency, next to the ticket cost   |

Inputs are validated with zod; every tool's schema is returned by `tools/list`. Prices carry their source and read time. Errors are plain: `no_live_ladder`, `invalid_input`, `cannot_plan`.

The same data is available over REST: `GET /api/exposure`, `/api/ladders`, `/api/perp` (free) and `/api/quote`, `/api/distribution` (paid).

## Paying with x402

Follows the x402 v2 Solana `exact` scheme, with the server as its own fee payer (no third-party facilitator, because the pm-AMM mock USDC is not Circle's).

**Over MCP**

1. Call the paid tool with no payment. The result has `isError: true` and `structuredContent` holding `PaymentRequired` (`accepts[0]` = amount, asset, `payTo`, `extra.feePayer`).
2. Build a transaction with the server's `feePayer` as fee payer: compute-budget limit and price, one SPL `TransferChecked` of the amount to `payTo`'s token account, and a memo nonce. Sign it with your wallet only (the fee-payer signature slot stays empty).
3. Retry the call with `_meta["x402/payment"]` = `{ x402Version: 2, accepted, payload: { transaction: <base64> } }`.
4. On success the result carries `_meta["x402/payment-response"]` = `{ success, transaction, network, payer }`.

**Over HTTP**: `GET /api/quote?...` answers `402` with a `PAYMENT-REQUIRED` header (base64 `PaymentRequired`); retry with a `PAYMENT-SIGNATURE` header (base64 `PaymentPayload`); success returns `PAYMENT-RESPONSE`.

`scripts/src/agent-demo.ts` does all of this; `apps/api/src/x402-client.ts` is the payment builder.

**What the server enforces before it signs:** accepted terms match the offer; the fee payer is first and appears in no instruction; exactly one transfer, of the right mint, to the right account, from the payer, at least the price; only compute-budget (limit at most 400,000, price at most 50,000 micro-lamports), SPL Token `TransferChecked` and Memo; no address lookup tables; and a simulation with signature verification passes. **It then runs the work, and only if that succeeds does it submit the payment.** A failed call is not charged.

## RPC proxy

`POST /api/rpc` forwards JSON-RPC to the project's devnet RPC provider so the browser never holds a key. A fixed list of methods only (reads, `sendTransaction`, `simulateTransaction`); `getProgramAccounts` only for the settler and pm-AMM programs; batches of at most 25; CORS for the Pages origin. The web app uses it first and the public devnet endpoint as a fallback.

## Deployment

`apps/api` is bundled by `scripts/build.mjs` (esbuild) into `apps/api/api/*.js`, which are committed so Vercel needs no install or build step. Vercel project settings: root directory `apps/api`, framework "Other". Environment: `API_FEE_PAYER_KEY` (required for paid calls; JSON array of the fee payer's secret key; holds a little devnet SOL only), `DEVNET_RPC_URL` (optional), `X402_PAY_TO`, `X402_PRICE_RAW`, `ALLOWED_ORIGINS` (optional). After changing `apps/api/src` or the engine, run `pnpm --filter @ballastline/api build` and commit the bundles.

Real paid calls on devnet: [2e97YBST…](https://explorer.solana.com/tx/2e97YBSTPg9Tf4EEarc5YnkFTkupYu3qSiCDaNPmRXiuFVxb3e4YZ3xP4NyTeBCoHudSoRW36WktWJtbtAWibj2h?cluster=devnet) (local), [3R1hDZMX…](https://explorer.solana.com/tx/3R1hDZMXdt7qmaAH3UmFYWFekoCKgqiyv1betD7zKPire3KeMsFy8sp6qn97c1Bb3ZLJ2vKJGzAF6Wh8MjAxDmBi?cluster=devnet) (Vercel, over MCP).
