# Ballastline — Progress

Last updated: 2026-12-02

## Task track

- [x] 0. Preflight (partially complete; open items listed below)
- [x] 1. Repo scaffold + CI + git hygiene (pushed to ace-coderr/ballastline. `settle.yml` and `factory.yml` are added in Step 3 together with the scripts they call, so no scheduled run points at missing code.)
- [x] 2. On-chain: Ballastline Settler (Anchor): 45 Rust tests, deployed to devnet, init test passed
- [x] 3. Market factory + settlement automation: factory CLI, settle proposer/finalizer and evidence publishing work on devnet. `settle.yml` (every 5 min) and `factory.yml` (weekly SOL + manual dispatch) are added and stay green/no-op until the user adds the secrets. NOT yet exercised in GitHub Actions.
- [x] 4. Core engine (71 unit tests; on-chain pricing validated: float model is 0.4-1.0% optimistic, so quotes use on-chain simulation)
- [x] **First complete end-to-end devnet flow (2026-12-02)**: exposure -> ladder -> exact quote -> buy -> expiry -> propose -> finalize -> claim. Record in `docs/lifecycle.md`. Dispute/escalation path is NOT yet run on devnet (covered by the 31 adversarial Rust tests only).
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

### Settler implemented and tested (2026-12-02)

- Program `programs/settler`: `register_market`, `propose`, `dispute`, `finalize`, `escalate_resolve`, `refund_stalled`. Design and trust model in [docs/settler.md](docs/settler.md). IDL generated to `idls/settler.json`.
- 45 Rust tests pass (5 unit, 9 lifecycle, 31 adversarial) against the REAL pm-AMM and Metaplex binaries in LiteSVM. Coverage includes: creator gating, rule validation, propose-before-expiry, outcome contradicting prices, double propose, dispute after window / same outcome / self-dispute / double dispute, double finalize, finalize with redirected bond or fake pm-AMM program, escalation by non-resolvers / one resolver twice / swapped winner account / double escalation, refund before timeout / misdirected refund, direct `resolve_market` by a non-authority, rules immutability, and bond conservation (sum of balances unchanged, vault empty at every terminal state).
- Real bug found and fixed by the tests: `Propose` crashed on-chain ("access violation") because a large pm-AMM `Market` account sat on the stack. All large accounts are now `Box`ed.
- Design decisions: factory key (`MARKET_CREATOR`) is a compile-time constant rather than a Config account (no first-caller race; LiteSVM cannot exercise an upgrade-authority gate). The PDA's own USDC token account must exist before anyone can trade (pm-AMM requires `creator_usdc`); the factory must create it.
- pm-AMM faucet verified: `POST https://pm-amm-devnet.vercel.app/api/faucet` with `{"wallet": "<pubkey>", "role": "builder"}` returns 1000 mock USDC per wallet per hour (5 per IP per day). SOL drip is currently disabled ("reserve"), so it cannot fund a deploy.

### Blocked: devnet SOL for the deploy

The settler binary is about 430 KB, so the deploy needs about 3 SOL of rent. `solana airdrop` fails on every attempt (rate limit). Needs the user to request devnet SOL for the deployer wallet through a browser faucet (see report). Deployer public key: `6j24VVFUJBGQTuiZDsMugMk358ZBczNUHN7bkZ9P1HVo`.

### Open items for Step 3

- Mock USDC supply: the pm-AMM faucet gives 1000 per wallet per hour. Seeding many ladders plus bonds may need more than that; decide between rotating wallets, or a Ballastline-owned 6-decimal mock mint (the settler accepts any 6-decimal mint) for the lifecycle demo.

### Devnet deploy and init test (2026-12-02): PASSED

- Program `CgUmirq6x7UarksmdamirY1x7JrVkcdKaFSwzNkT2Fh6` deployed to devnet. Deploy tx `23YJokf1BDLJ8ymDAkVodXaKhPTw5S9TQ4LPe7xJyRE4wj6urxLURW1h7y3zNcc72raHjSgCLv8bE9BjT9VfTrmv`. Upgrade authority = deployer `6j24VVFUJBGQTuiZDsMugMk358ZBczNUHN7bkZ9P1HVo`. Addresses in `config/devnet.json`.
- Cost: deployer 5.00 -> 3.89 SOL for the deploy (about 1.11 SOL). Each market costs the authority PDA about 0.027 SOL of pm-AMM rent; the factory pays about 0.002 SOL for the rules account and the PDA's USDC account.
- Init test (`scripts/src/devnet-init.ts`): factory registered a real GOLD market through the deployed settler (market `3F73gAB7cthyftYtK6Ea9bFyHYhke67g5y5MQs5Y5uSJ`). pm-AMM `market.authority` equals the settler PDA, owner is pm-AMM, rules read back correctly. Register tx `5jyBWgpKXmjHn7KRxSW8ZthZqwKwKMyJxckZvSz19mrq36SNvbfooKJpKYKq2gZ1p7nw35ThKiwAkoPBQUN13aHF`.
- Observation to handle in settlement: the Pyth XAU/USD push account was 15 minutes old at read time (flagged STALE by the engine), while earlier it was seconds old. The settle script must record the Pyth `publishTime` in the evidence and the proposer must pick a window around expiry; stale Pyth reads make the two sources a weaker pair and must be shown as such.
- Resolver keys for the demo are generated locally (`resolver-1..3` in the keys dir). They are Ballastline-controlled in this demo; the Settlement Court page must say so.

## Step 4 log: core engine (2026-12-02)

`packages/engine` (67 tests, strict TypeScript, no network in tests):

- `units.ts`, `exposure.ts`: exact fixed-point USDC maths; grams/kg/oz, litres/barrels, pounds/kg/tonnes conversions with stated constants; WTI-for-diesel hedge ratio 1.0 is labelled an assumption in the output and in the basis-risk note.
- `data/phoenix.ts`, `data/pyth.ts`: every value returned as `{value, source, url, fetchedAt, asOf, stale}`. Pyth push accounts are decoded over RPC (no Hermes, no receiver SDK).
- `ladder.ts`: strike-ladder solver. All ladder markets are "price >= K". Protect against a rise = buy YES; against a fall = buy NO. Staircase sized so it tracks the ideal line within a reported step error; budget mode bisects the coverage fraction; reports max cost (incl. 2% fee), break-even, deductible, uncovered tail, thin-market warning.
- `chain/pmamm.ts`: market reader, float estimate (`@pm-amm/sdk/math`), and the exact quote by simulating the real swap on chain (`simulateBuyQuote`), plus swap/deposit/claim builders from the pm-AMM IDL.
- `txpack.ts`: packs ladder buys into the fewest v0 transactions under 1232 bytes; shared fee-account instructions are sent once.
- `perp.ts`: Phoenix perp comparison. Liquidation price from Phoenix's published margin rule (maintenance = 50% of initial margin at max leverage), funding estimate from 7 days of real hourly rates, and a rolling-window backtest over real candles (4h candles reach back to Oct 2025, 1d candles further). This is an estimate for one isolated position, not account-specific.
- `distribution.ts`: market-implied distribution from ladder prices with isotonic repair of crossed quotes.
- `evidence.ts`, `settlement-evidence.ts`: canonical JSON (no floats), SHA-256, verification, and the evidence collector that mirrors the on-chain outcome and agreement rules.

Scripts (`scripts/src`): `devnet-init.ts`, `ladder-factory.ts` (strikes and opening odds from live Phoenix price and realised hourly volatility), `settle.ts` (idempotent propose and finalize), `e2e.ts` (full flow, writes `docs/lifecycle.md`).

## Step 3 + first end-to-end run log (2026-12-02)

Problems hit and fixed while getting the first real run to work (each is a finding for AUDIT.md):

1. First `deposit_liquidity` needs about 700k compute units (exceeded my 600k limit). Fixed: 1.4M.
2. The settler PDA pays about 0.035 SOL of rent per market (mostly Metaplex metadata) and ran dry mid-ladder. Fixed: factory tops it up before creating a ladder.
3. Public devnet RPC returns 429s under bursts, including on websocket confirmation. Fixed: scripts use a retrying fetch, polling confirmation, and quote simulations retry then fail loudly.
4. One pm-AMM swap uses about 620k compute units, so only two swaps fit in a transaction. Fixed: `packTransactions` is now compute-aware (3 tickets = 2 transactions).
5. Rungs under about 5% chance can be unbuyable at useful size (`InsufficientVault`, 6015, on a 3.6% rung). Fixed: the solver skips rungs under 5%; failed quotes are dropped with a note.
6. The float quote model is 0.4-1.0% more generous than the chain. Fixed: the exact quote is the on-chain simulation; the plan spends proportionally more to hit the target payout; premium paid matched the quote to the micro-dollar.
7. Liquidity seeding locks mock USDC until expiry; unwinding recovered $880 of $920 (about 4% lost per ladder). `reclaim-lp.ts` handles it.
8. Pyth XAU/USD push feed was 16 minutes stale at settlement time; flagged in the evidence warnings. The Settlement Court must show source ages.
9. Prettier reformatted evidence JSON. Verification is unaffected because `verifyEvidence` re-canonicalises; evidence directories are now excluded from formatting.

Two Bash tool calls were refused by the harness's removal-safety parser even though they deleted nothing (long scripts with embedded JS). Worked around by using file Edit/Write tools instead; no deletion was attempted.

Wallets (public keys; secrets are in `~/.ballastline/keys` in WSL, never in the repo):

| Role                                 | Public key                                     | Used in CI            |
| ------------------------------------ | ---------------------------------------------- | --------------------- |
| deployer (settler upgrade authority) | `6j24VVFUJBGQTuiZDsMugMk358ZBczNUHN7bkZ9P1HVo` | NO, never             |
| factory (compiled-in market creator) | `5TcWbm5YGY7sB1hCuuswUhjKkG5Gxag3ERuxwBKoY1Gd` | yes: `FACTORY_KEY`    |
| liquidity (seeds ladders)            | `7rCkU1PMPBqVppenFBChYyxBd7JDZciPqZyQtvhNskwY` | yes: `LIQUIDITY_KEY`  |
| settle-bot (proposer, bonds)         | `4ysGrDST5oF9JFLmVD3GUCAGWj3VYsMTLag5wkkfpAeu` | yes: `SETTLE_BOT_KEY` |
| demo trader                          | `APHjbHcvNgMkh8m5p1drDDVoxeAobZ9RzTdpcH6ZdtyH` | no                    |

Live demo ladder on devnet: WTI, 9 rungs, expires 2026-12-02T20:34:22Z (Phoenix-only sources, shown as the weaker pair).

## Session log: workflows, freshness, dispute demo, web app (2026-12-02)

**Done**

1. `factory.yml` and `settle.yml` triggered by hand and green in GitHub Actions. First run failed (both): GitHub passes an empty string for a missing optional secret and the code treated it as set; fixed with `||`.
2. Factory recycling: reclaims expired liquidity first (recovered $360 from 18 markets in one run), keeps at most 2 ladders live, asks the official pm-AMM faucet once (single wallet, no rotation) only when short, refuses early when devnet SOL is too low, skips closed or soon-closing commodity markets.
3. Source freshness: a price counts only if its own timestamp lies within [expiry - max age, expiry + 30 min] (Phoenix 2 min, Pyth 5 min before expiry). Handles weekends and closed gaps because the test uses the price's timestamp, not the read time. On-chain `sources_fresh` flag on `propose`; stale or disagreeing sources disable auto-finalize and send the market to the 2-of-3 resolver set. Evidence v2 lists each source's age and whether it counted. Program upgraded in place on devnet (same program id); 48 Rust tests, 81 engine tests.
4. Real dispute + escalation on devnet recorded in `docs/lifecycle.md`: honest proposer +$1, deliberately wrong disputer -$1, total conserved, vault empty, 2 of 3 resolvers signed.
5. Pre-push hook (`.githooks/pre-push`, installed by `pnpm install`): prettier, eslint, typecheck and `cargo fmt --check`. It caught one real failure on its first run.
6. Web app (`apps/web`): design tokens in one file plus a thin component layer; hash routing; wallet adapter (Phantom, Solflare) plus a clearly labelled in-browser Devnet Test Wallet; pages Home, Hedge Builder, Ladder Markets, Settlement Court. **Hedge Builder bought real protection in the browser on devnet** (see `docs/lifecycle.md`).

**Problems found (for AUDIT.md)**

- GitHub's cron never fired in 4+ hours; only manual dispatches ran. Fix: each factory run now starts a settlement watcher (workflow_dispatch with `watch_minutes`, checks every 45s for the ladder's lifetime, publishes evidence as it goes). The cron stays as a backstop. Ladders longer than about 5.5 hours (the weekly SOL ladder) still depend on the cron or a manual run.
- CI went red twice: Prettier on `PROGRESS.md`, then `cargo fmt` on new Rust tests. Both fixed; the hook now covers both.
- Browser: public devnet RPC rate-limited the page (hundreds of 429s) until reads were batched with `getMultipleAccounts` and limited to recent markets. `@anchor-lang/core` needs different imports in Node and in the browser; one shim handles both. The `Buffer` polyfill must load before everything else. The wallet adapter's connect must always emit its event.
- Old-layout settlement accounts (from before the freshness flag) cannot be decoded; the court labels them "older settlement format".
- Devnet SOL is the scarce resource: a program upgrade needs a 1.1 SOL buffer (refunded), each market costs about 0.035 SOL. Deployer holds about 0.5 SOL.

**Not built yet:** Exposure Profiler, Perp Lens, Portfolio, Underwriter Desk, Agent Access pages; MCP server and x402; AUDIT.md; full README and SUBMISSION.md; GitHub Pages deploy of the new app not yet checked live; Phantom/Solflare extension test.

## Session log: agent layer, desks, docs (2026-12-03)

**Done**

1. Exposure Profiler (live Phoenix price, real daily history, basis note) wired into the Hedge Builder.
2. Factory: `--expires-at` for long-dated ladders (commodity expiry must sit an hour inside an open CME session), `--max-live`, 7 strikes and $100 per strike by default. `settle.yml` has `chain_until` so a watcher starts its successor.
3. Shared desk code (ladders, positions, planning, purchase transactions) moved into the engine; web and API use the same code.
4. MCP server (8 tools) and x402 pay-per-quote on Vercel at https://ballastline-api.vercel.app. Merchant-sponsored x402 v2 Solana `exact`; payment taken only after the work succeeds. 15 payment tests. Real paid calls on devnet: local `2e97YBST…`, Vercel over MCP `3R1hDZMX…`. Anonymous access verified (no Vercel login wall). A failed call is not charged (payer balance checked).
5. Agent Access page and Underwriter Desk (book at each final price, Phoenix offset preview, deposit, take back).
6. AUDIT.md, README, docs/architecture.md, docs/mcp.md, SUBMISSION.md.

**Found by running it**

- pm-AMM refuses `withdraw_liquidity` after resolution; `claim_lp_residuals` recovers the stake. Our recycling had silently stopped recovering mock USDC; fixed, about $600 recovered.
- Node `fetch` to Phoenix failed intermittently (DNS). `getJson` now retries.
- Pool depth: a ~20 SOL hedge needs about $250 to $400 per strike for under 15% to 10% impact.

**Still to do:** long-dated ladders on Sunday 6 Dec (needs decision on depth and mock USDC), Phantom/Solflare test (user), demo video, update AUDIT.md after Sunday.

## Session log: RPC proxy, resume, reskin (2026-12-03)

1. Found live: a purchase failed at transaction 2 of 3 on a public-RPC 429. Added the `/api/rpc` proxy (allow-list, rate limit, CORS), a resilient fetch with backoff and fallback, a shared rate-limited Phoenix client, and partial-purchase resume (`resumeStatus`, `finishPurchase`). Proven live on the Pages site with a simulated mid-way failure ($7.96 then $6.80 = $14.76, the quoted maximum) and a straight 3-transaction purchase ($15.46).
2. Hedge Builder warnings collapsed into one What-to-know panel; the 1:1 unit conversion line is dropped.
3. Dark reskin through the tokens: near-black page with starfield and grain, rounded cards, gradient pill buttons, coral toggles, Inter Tight, wallet pill with address and Devnet tag, real footer. New Home with a ballast-weight hero, live stats, perp and settlement cards from real data, candle chart, FAQ.

## Session log: walkthrough, page review, SOL helper (2026-12-04)

1. Long-dated SOL ladder (strikes 55 to 75, $100 each, ends 17 Dec 12:02Z) with a chained settlement watcher to 17 Dec 14:00Z; the cron has its own concurrency group so it cannot cancel the chain.
2. Fresh-wallet walkthrough on the live Pages site, recorded in docs/lifecycle.md: faucet, buy, portfolio, settlement, claim ($2.57), effectiveness report. Found and fixed: first-click wallet connect (W8), stale balances (W9), no-strikes wording (W10), report stuck on unsettled after a claim (W13), 375px overflow (W14).
3. Devnet SOL helper (copy address, public faucet link) and an optional capped drip, built and tested but off.
