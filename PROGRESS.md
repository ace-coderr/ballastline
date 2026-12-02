# Ballastline — Progress

Last updated: 2026-12-02

## Task track

- [x] 0. Preflight (partially complete; open items listed below)
- [x] 1. Repo scaffold + CI + git hygiene (local only; GitHub remote not created yet. `settle.yml` and `factory.yml` are added in Step 3 together with the scripts they call, so no scheduled run points at missing code.)
- [ ] 2. On-chain: Ballastline Settler (Anchor): IN PROGRESS. CPI-from-PDA probe passed (see Step 2 log)
- [ ] 3. Market factory + settlement automation
- [ ] 4. Core engine
- [ ] 5. App pages 1-4
- [ ] 6. App pages 5-8
- [ ] 7. Agent layer (MCP + x402)
- [ ] 8. Deploy + devnet lifecycle run
- [ ] 9. Audit
- [ ] 10. README, docs, submission prep

## Step 0 results (2026-12-02)

### a) Toolchain

| Tool            | Windows                                    | WSL2 (Ubuntu 24.04)                                       |
| --------------- | ------------------------------------------ | --------------------------------------------------------- |
| node            | 24.20.0                                    | 20.20.2                                                   |
| pnpm            | 9.15.9                                     | uses the Windows shim only                                |
| git / gh        | 2.55.0 / logged in, scopes: repo, workflow | -                                                         |
| rustc / cargo   | 1.97.1                                     | 1.96.0                                                    |
| solana CLI      | missing                                    | 4.2.0 (Agave)                                             |
| anchor CLI      | missing                                    | 0.31.1                                                    |
| cargo-build-sbf | missing                                    | 4.1.0, platform-tools v1.54 (v1.52 and v1.53 also cached) |
| vercel CLI      | 50.3.2                                     | -                                                         |

Decision: build and test the Anchor program inside WSL2 (no install needed). Everything else on Windows.
Notes:

- WSL prints a harmless "Failed to start the systemd user session" warning on every call.
- Solana config in WSL points at mainnet-beta. Always pass `--url devnet` explicitly.
- Existing unrelated keypairs live in WSL `~/.config/solana`. Ballastline will generate its own dedicated keypairs and will not touch them.
- The SDK expects Anchor 1.0 client libs (see b). The installed CLI is 0.31.1. Check `declare_program!` compatibility with the pm-AMM IDL (spec 0.1.0) before relying on it.

### b) PREDICT pm-AMM

- Program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` is executable and upgradeable on BOTH devnet and mainnet-beta (confirmed via RPC).
- `@pm-amm/sdk` latest is **0.2.0** (published 2026-09-24). The "0.1.0 outdated DAO address" concern does not apply to 0.2.0. Bundled IDL address matches the program ID above.
- SDK peer deps: `@solana/web3.js ^1.98` (npm latest is 3.x, so PIN 1.98.x), `@anchor-lang/core ^1.0`, `@solana/spl-token ^0.4`. ESM build breaks under raw Node because of the CJS `BN` import: use a bundler, tsx, or the CJS build.
- Devnet mock USDC mint: `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ` (6 dp). Mainnet USDC: `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`.
- Limits confirmed from IDL and SDK docs:
  - 2% swap fee on the USDC leg (split 50% DAO / 50% market creator). `estimateSwapOutput` is fee-unaware, so we must apply the 2% ourselves.
  - Market duration 5 min to 30 days (`InvalidMarketDuration`).
  - `resolve_market(winning_side)` accounts: `signer`, `market`. Docs say "Authority-only".
- `initialize_market` takes `authority` as a signer and writable account. The IDL has **no instruction to change the authority afterwards**. Design consequence: the settler program must itself CPI `initialize_market` so the settler PDA is the authority from creation. The PDA signs via `invoke_signed`. It must hold lamports for rent.
- Not yet verified: that `resolve_market` accepts a PDA signer via CPI (needs a devnet or localnet test), and the seed price range of 1%-99%.
- Reference repos exist: abelmarnk/pm-amm, Mattdgn/pm-amm, sparkfun-labs/pm-amm (all MIT). The Horagon repo is `horagon-labs/horagon` (file tree seen, it vendors pm-AMM and has an upgrade-authority check). Not studied yet.
- Faucet `https://pm-amm-devnet.vercel.app/api/faucet`: endpoint is live (GET returns 405, OPTIONS returns 204). POST body shape not yet tested.

### c) Phoenix public API (keyless, read-only, mainnet)

Base `https://perp-api.phoenix.trade`. Working endpoints:

- `GET /exchange/markets` returns 115 markets with metadata, fees, leverage tiers, risk factors.
- `GET /v1/market/{symbol}/mark-price`
- `GET /v1/market/{symbol}/stats` (history: mark_price, spot_price, open_interest) and `/stats/latest`
- `GET /v1/view/orderbook/{symbol}` (bids and asks as `[price, size]`)
- `GET /v1/candles/{symbol}?timeframe=1h&limit=N` (fields: time (ms), open/high/low/close, markOpen/markHigh/markLow/markClose, volume)
- `GET /v1/funding/{symbol}/rates` (hourly `fundingRatePercentage`) and `/v1/funding/overview/{symbol}`
- `GET /v1/market/commodity-calendar` (cme_commodities schedule). Per-market calendar gives next transition times.
- `/v1/candles_v2/{symbol}` returned 400 with the params I tried. Not needed.
- WebSocket: `wss://perp-api.phoenix.trade/v1/ws`, not yet exercised.

Exact symbols for our underlyings: **GOLD** (XAU/USD, USD per troy oz), **SILVER**, **COPPER**, **WTIOIL**, **SOL**. All "active". Live readings: GOLD about 3,601, WTIOIL 87.05, COPPER about 5.60, SOL 72.54.
GOLD is `isolatedOnly: true` with 25x max leverage. Funding interval is 1 h.
Docs: https://docs.phoenix.trade/llms.txt. Rise SDK `@ellipsis-labs/rise` 0.11.1.

### d) Pyth

- Hermes REST returns **401** without a key, as expected. Not used.
- `@pythnetwork/pyth-solana-receiver` 0.17.0 crashes under Node 24 (`rpc-websockets` export error). Fallback that works: derive the shard-0 push-oracle PDA (program `pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT`, seeds `[u16 shard, 32-byte feed id]`) and decode the `PriceUpdateV2` account over plain RPC. Verified live on mainnet:
  - SOL/USD fresh (published within about a minute)
  - XAU/USD fresh
  - **XAG/USD stale** (last publish 2026-07-03), so it cannot serve as a settlement source
- **Open:** no confirmed fresh Pyth push feed for WTI or copper. Second independent source for WTIOIL, COPPER and SILVER is unresolved (see Decisions needed).

### e) x402 on Solana devnet

- `@x402/express`, `@x402/fetch`, `@x402/svm`, `@x402/core` are all at 2.33.0 (published 2026-12-01).
- `https://x402.org/facilitator/supported` lists `solana-devnet` (v1) and `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` (v2) with `transactionVersions: [0,1]`. v0 is supported. Fee payer `CKPKJWNdJEqa81x7CkZ14BVPiY6y16Sxs7owznqtWYp5`.
- Issue #4383 could not be checked: the coinbase/x402 repo has issues disabled. A real paid devnet call is still required before building the page (Step 7).

### f) Official hackathon rules (re-checked against the live page)

- Deadline: "Submissions close: Tuesday 8 December, 4:00pm ET" (the page shows no UTC; 4pm ET in December is 21:00 UTC). Edits are allowed until close. Judging runs through 15 Dec.
- Deployment cluster: **the page states no devnet/mainnet requirement.**
- Video: **the page states no video requirement and no length.** The pm-AMM bounty asks for "a short demo". The "<=3 min" figure in the brief is not on the page.
- Submission: at least one link (GitHub, live demo, or video). Open-source components are allowed if disclosed. No AI-usage disclosure rule on the page. Work must be built during the hackathon.
- Main track: $50,000 pool, 6 places ($9,900 down to $7,100). Judging partners: World, Phoenix, Solflare. Criteria: real user and problem, working end-to-end demo, why Solana, execution.
- Bounty "Best use of the pm-AMM by PREDICT" ($1,000, sponsor Spark): pm-AMM must be core, "not a side feature or a mock". Judging order: **traction (real on-chain users, trades, volume, fees)**, why pm-AMM, narrative, depth of integration, product today, standalone potential. The prize is a $1,000 investment, not a grant. If no entry meets the bar, no winner.

## Decisions

1. **Devnet-only confirmed by user (2026-12-02).** Accepted trade-off: weaker score on the pm-AMM bounty's "traction" criterion. README and SUBMISSION.md must say plainly that all activity is devnet / mock USDC.
2. Second settlement source: SOL and GOLD use Phoenix mark + Pyth push account (two independent sources). WTIOIL and COPPER have no fresh Pyth push feed, so they use Phoenix mark + Phoenix index/spot price, labelled in the Settlement Court as "same-venue sources, weaker assurance". Re-check for a Pyth WTI/copper feed during Step 3.
3. **Silver is dropped** (user decision): the only Pyth XAG/USD push feed is stale (July 2026). Reinstate only if a fresh feed is found.
4. License: MIT.

## Fallbacks applied

- Pyth receiver SDK replaced by raw RPC decode of push accounts (Step 0d).

## Must-do-by-user items

None yet.

## Step 2 log

### CPI-from-PDA probe (2026-12-02): PASSED

Setup: LiteSVM (Rust, `programs/settler/tests/cpi_probe.rs`) running the REAL pm-AMM binary and Metaplex metadata program dumped from devnet, plus the settler built with `cargo build-sbf --tools-version v1.52`.
Dumped pm-AMM sha256 `f8c52a12d4355fd6f1b9d82fd1e593513d7492791ec47f7e293cf697f5063460` (devnet, 2026-12-02).

Results:

- Settler `create_market` CPIs pm-AMM `initialize_market` with the settler's `["authority"]` PDA as signer. The market ends up owned by pm-AMM with `market.authority == PDA`. The PDA paid the account rent itself.
- `resolve_market` via CPI before `end_ts` is rejected (MarketNotExpired).
- `resolve_market` via CPI after `end_ts` succeeds. `winning_side` is stored as 1 = Yes, 2 = No (0 = unresolved).
- Control: a normal wallet calling `resolve_market` directly is rejected, so the CPI success is meaningful.

Not yet tested (next): `creator_usdc` for `swap` when the creator/authority is a PDA (the 1% creator fee needs a token account owned by the PDA); `deposit_liquidity` and buys against a PDA-authority market; claims after settler-driven resolution.

### Toolchain notes

- `cargo build-sbf` with platform-tools v1.54 fails (broken cache). Use `--tools-version v1.52`.
- In WSL, run builds with `CARGO_TARGET_DIR=~/.ballastline/target` (the repo sits on the Windows drive and is slow). Program and deployer keypairs live in `~/.ballastline/keys` (outside the repo, never committed).
- Settler program ID: `CgUmirq6x7UarksmdamirY1x7JrVkcdKaFSwzNkT2Fh6`.
