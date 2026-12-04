# Ballastline

A capped-loss hedging desk on Solana. Say what price risk you carry (fuel, gold, copper, or SOL income) and Ballastline turns it into a small ladder of prediction-market protection tickets on [PREDICT's pm-AMM](https://predict-pm-amm.dev). What you pay is the most you can lose. Nothing can be liquidated.

> **Devnet only.** Every transaction uses Solana devnet and pm-AMM's mock USDC. The only mainnet access is read-only Phoenix and Pyth price data.

- App: https://ace-coderr.github.io/ballastline/
- Agent API (MCP server and x402): https://ballastline-api.vercel.app (MCP endpoint `/mcp`, health `/api/health`)
- Self-audit: [AUDIT.md](AUDIT.md) · Submission notes and demo script: [SUBMISSION.md](SUBMISSION.md)

## The problem

A fleet that burns diesel, a jeweller holding gold, a treasury paid in SOL: each carries a price risk it cannot easily hedge. A perpetual future hedges it, but it can be liquidated, charges funding, and its loss has no ceiling. A prediction-market ticket pays a fixed amount if a price ends above or below a strike, and the most you can lose is what you paid. A ladder of such tickets at several strikes approximates a hedge with a known worst case.

## How it works

1. **Exposure.** You enter litres, grams, kilos or SOL. We convert to the market's unit, price it live from Phoenix, show a typical swing from real history, and state the basis risk (diesel is not crude oil).
2. **Ladder.** Ballastline creates sets of pm-AMM markets, one per strike ("price at or above K at time T"), centred on the live price with strikes from realised volatility. A solver picks the tickets that approximate your exposure as a staircase and quotes each one by simulating the real swap on chain.
3. **Buy.** You sign one or two transactions. The premium is the maximum loss; price impact is shown, and oversized orders are capped with a warning.
4. **Settle.** The market resolves through our own **settler program**, which is the authority of every market: a bonded proposal from two independent price sources, a dispute window, and a 2-of-3 resolver vote for disputes and stale or disagreeing sources. Every proposal carries a hash of a published evidence file.
   If a purchase stops part-way, the page shows exactly which tickets landed and finishes only the missing ones, so nothing is bought twice.
5. **Claim.** Winning tickets pay 1 mock USDC each; the Portfolio page claims them and reports how well the hedge worked.

Also: a **Perp Lens** (the same exposure as a Phoenix perp: liquidation price, funding, how often real history would have liquidated it), an **Underwriter Desk** (the liquidity side of the book and a Phoenix offset preview), and an **agent layer** (MCP tools; paid quotes with x402).

## Program and addresses (devnet)

| Item                                             | Value                                                                                            |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| Settler program                                  | `CgUmirq6x7UarksmdamirY1x7JrVkcdKaFSwzNkT2Fh6`                                                   |
| pm-AMM program (PREDICT)                         | `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`                                                   |
| Mock USDC mint                                   | `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ`                                                   |
| Market authority PDA                             | `4mq7nQiBYJVPTwTZLxdfYmqgvvQXuk34wbRqE4paXBW9`                                                   |
| Factory key (only key that may register markets) | `5TcWbm5YGY7sB1hCuuswUhjKkG5Gxag3ERuxwBKoY1Gd`, compiled into the program                        |
| **Settler upgrade authority**                    | `6j24VVFUJBGQTuiZDsMugMk358ZBczNUHN7bkZ9P1HVo`, a single devnet key that can replace the program |

All addresses: [config/devnet.json](config/devnet.json). A full recorded run (exposure, ladder, quote, purchase, settlement, claim) and a real dispute with escalation are in [docs/lifecycle.md](docs/lifecycle.md).

## Architecture

```
 Phoenix API ─┐                                   ┌─ web app (GitHub Pages)  ── wallet signs
 Pyth oracle ─┼─► packages/engine ◄───────────────┤
 pm-AMM ──────┘   exposure · ladder solver ·      └─ apps/api (Vercel)  ── MCP + x402 ── agents
                  quotes · tx building
                         ▲
 scripts + GitHub Actions: factory (create ladders) · settle watcher (propose / finalize) · evidence branch
                         ▼
 programs/settler  ── authority of every market ── CPI ──► pm-AMM
```

Details: [docs/architecture.md](docs/architecture.md), [docs/settler.md](docs/settler.md), [docs/mcp.md](docs/mcp.md).

| Path                | Purpose                                                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `programs/settler`  | Anchor program: bonded, dispute-windowed settlement for pm-AMM markets                                                        |
| `packages/engine`   | TypeScript core shared by the app and the API: exposure, ladder solver, pricing, planning, transaction building, data clients |
| `apps/web`          | React + Vite app, deployed to GitHub Pages                                                                                    |
| `apps/api`          | Vercel functions: MCP server and x402 endpoints                                                                               |
| `scripts`           | Market factory, settlement bot, reclaim, devnet seeding, lifecycle and agent demos                                            |
| `.github/workflows` | CI, Pages deploy, ladder factory, settlement watcher                                                                          |

## Run it

Requires Node 20+ and pnpm 9. The Anchor program is built in WSL2 or CI (Solana CLI 4.x, Anchor 0.31+).

```sh
pnpm install
pnpm test        # engine and API tests (program tests: cargo test in programs/settler, in WSL2 or CI)
pnpm typecheck
pnpm lint
pnpm --filter web dev          # the app on http://localhost:5173
pnpm --filter @ballastline/api build && node apps/api/scripts/dev-server.mjs   # the API locally
```

Scripts use keys from `~/.ballastline/keys` (or `BALLASTLINE_KEYS`); nothing secret is in the repository. A runnable agent that pays for a quote: `pnpm --filter @ballastline/scripts exec tsx src/agent-demo.ts --url https://ballastline-api.vercel.app/mcp`.

## What is real, mocked, and trusted

| Real                                                                                                              | Mocked or devnet                            | Trusted                                                                                                                                                     |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Phoenix prices, funding and candles; Pyth oracle prices; pm-AMM trading; the settler program; settlement evidence | All money (mock USDC); the network (devnet) | Factory key; 2-of-3 resolvers (all held by the team in this demo); settler upgrade key; pm-AMM (unaudited); the proposer's attestation, bounded by disputes |

A first-time visitor needs about 0.05 devnet SOL for fees; the app links the public faucet and offers a capped one-click drip for brand-new wallets (0.05 SOL once, 20 a day, stopping at a reserve floor).

Known limits, found by running it, are in [AUDIT.md](AUDIT.md). The short version: pools are thin, so large hedges show a price impact; liquidity providers earn no fees on pm-AMM; the demo dispute window is 120 seconds; Phantom and Solflare are wired but untested.

## Open-source dependencies

Disclosed as the hackathon allows.

- [pm-AMM by PREDICT](https://predict-pm-amm.dev): `@pm-amm/sdk` 0.2.0 (MIT) and the deployed program, for the prediction-market AMM
- Anchor (Rust crate and `@anchor-lang/core`)
- `@solana/web3.js`, `@solana/spl-token`, Solana wallet adapter
- Phoenix public API (read-only market data) and Pyth push-oracle accounts (read-only)
- `@modelcontextprotocol/sdk` (MCP server and client) and `zod`
- The x402 v2 Solana `exact` scheme is implemented in `apps/api/src/x402.ts` from the public specification; no x402 package is used
- React, Vite, react-router, esbuild, vitest, fast-check, TypeScript

## Licence

MIT, see [LICENSE](LICENSE).
