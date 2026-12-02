# Ballastline

A capped-loss hedging desk on Solana. Describe a real-world price exposure (fuel, gold, copper, or SOL income) and Ballastline turns it into a ladder of prediction-market protection tickets. Each ticket's maximum loss is the premium, fixed up front, so nothing can be liquidated.

> **Devnet only.** Every transaction uses Solana devnet and mock USDC. The only mainnet access is read-only Phoenix and Pyth data.

Status: under construction. See [PROGRESS.md](PROGRESS.md).

## Layout

| Path                | Purpose                                                           |
| ------------------- | ----------------------------------------------------------------- |
| `programs/settler`  | Anchor program: bonded, dispute-windowed settlement for pm-AMM    |
| `packages/engine`   | TypeScript core: exposure math, ladder solver, pricing, tx builds |
| `apps/web`          | React + Vite app, deployed to GitHub Pages                        |
| `apps/api`          | Vercel serverless: MCP server and x402 endpoints                  |
| `scripts`           | Market factory, settlement, devnet seeding, lifecycle run         |
| `.github/workflows` | CI, Pages deploy, scheduled factory and settlement                |

## Develop

```sh
pnpm install
pnpm test        # unit tests
pnpm typecheck
pnpm lint
pnpm build
```

Requires Node 20+ and pnpm 9. The Anchor program is built in WSL2 or CI (Solana CLI 4.x, Anchor 0.31+).

## Settler and trust

The settler program is documented in [docs/settler.md](docs/settler.md). Its upgrade authority is the deployer key, a single devnet key. The post-hackathon plan is a multisig with a timelock, then renouncing it. The factory key that may register markets is compiled into the program.

## Open-source dependencies

Disclosed as the hackathon allows; the full list will be completed with the final README.

- pm-AMM by PREDICT (`@pm-amm/sdk`, MIT) for the prediction-market AMM
- Anchor (Rust and TypeScript)
- Phoenix public API and Rise SDK (read-only data)
- Pyth push oracle accounts (read-only)
- x402 packages
