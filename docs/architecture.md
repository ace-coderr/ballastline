# Architecture

## Components

| Component                                               | Where it runs            | Job                                                                                                                                                                                                                                    |
| ------------------------------------------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Settler program                                         | Solana devnet            | Authority of every Ballastline market on pm-AMM. Creates markets by CPI, holds immutable rules, runs the bonded propose / dispute / finalize / escalate process, then calls pm-AMM `resolve_market`.                                   |
| Engine (`packages/engine`)                              | Browser, Vercel, scripts | One implementation of exposure conversion, the ladder solver, price-impact sizing, exact on-chain quoting, plan building, transaction building, and the Phoenix and Pyth clients. Shared so the app and agents quote identical hedges. |
| Web app (`apps/web`)                                    | GitHub Pages             | Pages: Your exposure, Hedge builder, Perp lens, Ladder markets, Settlement court, Portfolio, Underwriter desk, Agent access. Talks to devnet RPC, Phoenix and the API directly from the browser. No backend of its own.                |
| Agent API (`apps/api`)                                  | Vercel functions         | MCP server and x402 pay-per-quote endpoints. Stateless.                                                                                                                                                                                |
| Factory and settlement bots (`scripts`, GitHub Actions) | GitHub-hosted runners    | Create ladders (`factory.yml`), then watch for expiry and propose and finalize outcomes (`settle.yml`), publishing evidence files to the `evidence` branch.                                                                            |

## Data flow for a hedge

1. The visitor's exposure is converted to market units with a live Phoenix mark (`profileExposure`).
2. `loadLadders` reads market rules from the settler program and pool state from pm-AMM (two `getProgramAccounts`-style reads, then batched `getMultipleAccounts`).
3. `solveLadder` chooses up to five tickets that approximate the exposure as a staircase, skipping strikes under 5% chance. `planHedge` replaces each estimate with a simulated on-chain swap, and `sizeForImpactLimit` finds the largest order under the price-impact limit if the order is large.
4. `buildPurchaseTransactions` packs the swaps into v0 transactions by compute budget (each swap's compute need is measured by its pricing simulation: about 620k units on shallow pools, 700k to 750k on deep long-dated ones, so one or two swaps per transaction). The buyer's wallet signs.
5. After expiry the settle bot reads two independent sources, writes an evidence file with each price, its timestamp and whether it counted, and calls `propose` with the evidence hash and a bond. After the dispute window it calls `finalize`; a dispute, a disagreement or a stale source routes to `escalate_resolve` (2 of 3 resolvers).
6. Winners call pm-AMM `claim_winnings` (Portfolio page).

## Settlement trust path

```
Phoenix mark ─┐                                     ┌─ dispute (anyone, bond) ─► 2-of-3 resolvers
              ├─► evidence JSON ─► sha256 ─► propose┤
Pyth / index ─┘   (ages, counted?)   (on chain)     └─ window ends, sources agree+fresh ─► finalize ─► resolve_market
```

The program stores the two attested prices, the freshness flag and the evidence hash. It cannot fetch prices itself; anyone can re-derive the outcome from the published file (`scripts/src/verify-evidence.ts`) and dispute a wrong proposal.

## Ladders and liquidity

Each ladder is one underlying and one expiry, with several "price at or above K" markets seeded with mock USDC by the liquidity wallet. Liquidity is locked until the market ends. Recycling: before creating a new ladder the factory unwinds expired ones, using `withdraw_liquidity` before resolution and `claim_lp_residuals` after it (pm-AMM refuses a withdrawal on a resolved market), then `redeem_pair`. Long-dated ladders use a fixed `--expires-at` that must fall at least an hour inside an open CME session for commodities.

## Why a watcher, not cron

GitHub's schedule did not fire for hours during development. Each factory run now starts a settlement watcher (a dispatched workflow looping every 45 seconds), and `chain_until` lets a watcher start its successor so one dispatch covers days.

## Agent layer

`apps/api/src/http.ts` is the entry for every function (CORS, rate limit, routing); `mcp.ts` registers the tools with the MCP SDK; `gate.ts` verifies a payment, runs the work, then settles; `x402.ts` holds the payment rules. Details in [mcp.md](mcp.md).
