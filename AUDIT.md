# Ballastline self-audit

Written 3 December 2026 by the builders, against commit `c7036db` and the live devnet deployment. This is **not** an independent audit. It lists what we checked, what we found, what we fixed, and what is still open or only accepted. Findings we found by running the system are marked with how we found them.

Everything is devnet and mock USDC. No finding here involves real funds.

## Scope and method

| Area                                 | What we did                                                                                                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Settler program (`programs/settler`) | Read every instruction; 48 Rust tests including adversarial cases; ran the full lifecycle and a real dispute with escalation on devnet (`docs/lifecycle.md`). |
| Engine (`packages/engine`)           | 87 unit and property tests; compared model quotes with on-chain simulations; compared premium paid with the quote on real purchases.                          |
| Web app (`apps/web`)                 | Bought real protection and claimed winnings in a browser with the in-app test wallet; exercised every page against live data.                                 |
| Agent API (`apps/api`)               | 15 tests for payment verification; real paid MCP and REST calls against the live Vercel deployment; anonymous access check.                                   |
| Operations                           | GitHub Actions (factory, settlement watcher, CI, Pages), key handling, devnet SOL and mock USDC budgets.                                                      |

Not covered: a formal verification, a third-party review, mainnet behaviour, load testing, and the Phantom and Solflare browser extensions (the wallet adapter is wired for both; only the in-app test wallet has been driven end to end).

## Summary

| #   | Area    | Finding                                                                                                                                                           | Severity | Status                   |
| --- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------ |
| P1  | pm-AMM  | `withdraw_liquidity` is refused after a market resolves; our recycling stopped recovering money                                                                   | High     | Fixed (found by running) |
| S1  | Settler | A stale price could finalise a market                                                                                                                             | High     | Fixed                    |
| S2  | Settler | Bond is a flat $1 whatever the market holds                                                                                                                       | Medium   | Open (demo parameter)    |
| S3  | Settler | Prices and their freshness are attested by the proposer, not checked on chain                                                                                     | Medium   | Accepted, mitigated      |
| S4  | Settler | Resolvers (2 of 3) and the upgrade key are all controlled by the team                                                                                             | Medium   | Accepted, disclosed      |
| S5  | Settler | Demo dispute window is 120 seconds                                                                                                                                | Low      | Open (demo parameter)    |
| S6  | Settler | A stalled escalation leaves a market unresolved for 7 days, then bonds refund but it stays open                                                                   | Low      | Accepted                 |
| S7  | Settler | Settlements from before the freshness flag cannot be decoded by current clients                                                                                   | Low      | Accepted (devnet only)   |
| E1  | Engine  | Float quote model was 0.4 to 1.0% more generous than the chain                                                                                                    | Medium   | Fixed                    |
| E2  | Engine  | Rungs under about 5% chance fail on chain (`InsufficientVault`)                                                                                                   | Medium   | Fixed                    |
| E3  | Engine  | One swap uses about 620k compute units; naive packing failed                                                                                                      | Medium   | Fixed                    |
| E4  | Engine  | A single dropped Phoenix request aborted a whole factory run                                                                                                      | Medium   | Fixed (found by running) |
| E5  | Engine  | Diesel hedged with WTI crude assumes a 1.0 hedge ratio                                                                                                            | Medium   | Disclosed in the UI      |
| M1  | Markets | Thin pools: a large hedge moves the price a lot                                                                                                                   | High     | Mitigated, depth open    |
| W1  | Web     | Public RPC rate limits broke the page                                                                                                                             | Medium   | Fixed                    |
| W2  | Web     | The page failed instead of saying no ladder was live                                                                                                              | Medium   | Fixed                    |
| W3  | Web     | Phantom and Solflare not tested                                                                                                                                   | Medium   | Open                     |
| W4  | Web     | The in-app test wallet keeps its key in browser storage                                                                                                           | Low      | Accepted (test only)     |
| A1  | API     | Payment taken only after the paid work succeeds                                                                                                                   | n/a      | By design, tested        |
| A2  | API     | Fee payer could be drained by a crafted payment transaction                                                                                                       | High     | Prevented, 15 tests      |
| A3  | API     | One payment could buy two answers by racing two instances                                                                                                         | Low      | Accepted                 |
| A4  | API     | Rate limiting is per instance, not global                                                                                                                         | Low      | Accepted                 |
| O1  | Ops     | GitHub's cron did not fire for hours                                                                                                                              | High     | Fixed (watchers)         |
| O2  | Ops     | Mock USDC and devnet SOL are scarce                                                                                                                               | Medium   | Open, budgeted           |
| W17 | Web     | The Devnet Test Wallet did not reconnect after a page reload                                                                                                      | Low      | Fixed                    |
| O5  | Ops     | The pm-AMM mock-USDC faucet has a global daily cap; when it is hit, new visitors get no USDC                                                                      | Medium   | Mitigated ($25 fallback) |
| G1  | Markets | Pyth's gold push feed updated about hourly overnight; a stale Pyth price at expiry means the gold ladder settles through the resolvers instead of auto-finalising | Medium   | Accepted, mitigated      |

## Settler program

**What it does.** pm-AMM's `resolve_market` can only be called by a market's authority, and the authority can never be changed. The settler creates every Ballastline market itself, so it is the authority. It resolves a market only through a bonded proposal, a dispute window, and (when contested) a 2-of-3 resolver vote. See `docs/settler.md`.

**Checked and holding.** Only the compiled-in factory key can register markets. Rules are immutable once written. A proposal needs `now >= expiry` and the outcome must match the attested prices when the two sources agree. A dispute must come strictly inside the window and carry the opposite outcome. `finalize` needs: window elapsed, no dispute, sources agree, sources fresh. Bond movements check that the destination token account belongs to the right owner. Arithmetic uses checked operations; the tolerance comparison is exercised at `u64::MAX`.

**S1, fixed.** The first design let a price that was hours old count towards settlement; around a weekend or a closed market that could settle a market on a price that no longer applied. Now a price counts only if its own timestamp lies within `[expiry - max age, expiry + 30 min]` (Phoenix 2 minutes, Pyth 5 minutes before expiry). The proposer attests freshness on chain as `sources_fresh`; `finalize` refuses when it is false (`SourcesStale`), and the market goes to the resolvers. The evidence file lists every source's age and whether it counted. The program was upgraded in place on devnet; the 48 tests include stale-source cases.

**S2, open.** The proposer's bond and the disputer's matching bond are a flat $1 in the demo. In a market with real money in it the bond should scale with what the market holds, otherwise a wrong proposal can be worth the bond. We left it as a per-market rule (it is already a parameter in `MarketRules`) but the factory does not scale it yet.

**S3, accepted and mitigated.** The program cannot fetch prices; it stores what the proposer attests. Security therefore rests on anyone being able to dispute inside the window. Mitigation: every proposal carries a SHA-256 of a published evidence file (`evidence` branch), and `scripts/src/verify-evidence.ts` re-derives the outcome from the file. The Settlement Court shows each source's age and whether it counted.

**S4, accepted and disclosed.** The three resolver keys are all held by the team, and the settler's upgrade authority is a single devnet key (`6j24VV…HVo`) that is never in CI. Both are stated in the README trust table. Post-hackathon plan: independent resolvers, then a multisig with a timelock, then renouncing the upgrade authority.

**S5, S6, S7.** The 120-second dispute window is a demo setting so a live demo can finish; real markets want hours. After a stalled dispute `refund_stalled` returns every bond after 7 days but the market stays unresolved until someone proposes again. Settlement accounts created before `sources_fresh` existed are shown as "older settlement format".

## pm-AMM dependency

**P1, fixed (high impact, found by running it).** Our factory recycles mock USDC by unwinding expired liquidity before creating the next ladder. After the settler resolved markets, the unwind started failing for all of them: pm-AMM's `withdraw_liquidity` returns `MarketAlreadyResolved`. The liquidity wallet dropped from $300 to $100 with no way to recover it through the withdrawal path. The program's own docs show the way out: `claim_lp_residuals` is allowed after resolution and hands the provider its YES and NO tokens, which `redeem_pair` turns back into USDC. We added `buildClaimLpResidualsIx`, taught `reclaim` to use it for resolved markets, and the underwriter desk uses the same path. About $600 came back. Lesson recorded for anyone building on pm-AMM: **unwind liquidity before resolution if you can, and after resolution use `claim_lp_residuals`, not `withdraw_liquidity`.**

Other things about pm-AMM we depend on and cannot change: the program is unaudited and holds all trading funds; its swap fee goes to its DAO and the market creator, so **liquidity providers earn no fees** and can lose money (the underwriter desk says so); pools can be thin.

## Pricing engine

- **E1.** The float model of a swap quote was up to 1.0% more generous than the chain. The plan now uses the exact on-chain simulation and spends proportionally more to hit the target payout. On the first browser purchase the premium paid matched the quote to the micro-dollar.
- **E2.** Rungs under about 5% chance often cannot be bought at useful size. The solver skips them; a failed quote is dropped with a note instead of showing a guess.
- **E3.** `packTransactions` is compute-aware. A swap's compute need is now measured by the same simulation that prices it (see E6) instead of assumed; shallow pools still fit two swaps per transaction, deep ones one. A first liquidity deposit needs about 1.3M units.
- **E4.** `PhoenixClient` now retries twice on network blips and 5xx/429. Found when a factory run died on "fetch failed" with a perfectly healthy API (our development machine's DNS lookup failed intermittently).
- **E5.** "Fuel" is hedged with WTI crude. Diesel is not crude; the default ratio of 1.0 is an assumption and the basis-risk note appears on the profiler, the builder and in the MCP output. A different ratio can be entered.

## Market depth (M1)

A ladder's pools are small, so a hedge of tens of SOL moves them. We modelled it: for a roughly 20 SOL hedge, price impact is large at $40 per strike, about 15% near $250 and about 10% at $400. What is in place: price impact is computed per ticket from the exact quote and shown; above 10% it warns; above 15% the plan suggests the largest size that fits and the visitor must tick a confirmation to go larger; above 30% the confirmation is stronger. The factory now defaults to 7 strikes and $100 per strike. **Still open:** real depth is limited by the mock USDC we can obtain (the official faucet gives $1,000 per wallet per hour), not by code.

## Web app

- **W1.** The page produced hundreds of 429s from the public RPC until reads used `getMultipleAccounts` and covered only recent markets; retries were added to data hooks.
- **W2.** With nothing live, pages now say "no live ladder right now" and the Hedge Builder lists which assets have one.
- **W3.** Phantom and Solflare: wired, **not tested**. The in-app Devnet Test Wallet is clearly labelled and was used for every browser purchase and claim.
- **W4.** That test wallet stores its key in the browser. It is for devnet only and says so; do not import a real key.
- Verified in the browser: Exposure Profiler (live price, 364 days of real daily history, hand-off to the builder), Hedge Builder purchase, Portfolio claim (one transaction, balance 901.34 to 1,001.11), Perp Lens (real Phoenix data), Underwriter Desk (book, perp offset preview), Agent Access (live calls).

### Found live: RPC 429 and the half-finished purchase (W5, W6, W7)

A real purchase from the Hedge Builder failed at "Sending transaction 2 of 3" with `429 Too many requests for a specific RPC call` from the public devnet RPC. Two things were wrong. First, the browser talked to the shared public endpoint, which throttles per method. Second, a purchase is several transactions, so a failure in the middle leaves some tickets bought and some not, and pressing Buy again would buy the first ones twice.

**Fixes.**

- **RPC proxy.** `/api/rpc` on the Vercel API forwards JSON-RPC to the paid provider whose URL lives only in the Vercel environment. It forwards a fixed list of methods (`requestAirdrop` and the rest are refused), allows `getProgramAccounts` only for our two programs, caps batches at 25 and bodies at 120 KB, rate-limits per IP, and allows only the Pages origin. The web app uses the proxy first and the public endpoint only as a fallback. The built bundle was searched for provider names and key patterns and contains none; the only RPC URLs in it are the proxy and the public endpoint.
- **Backoff.** Every RPC request retries on 408, 425, 429, 5xx and network errors with exponential backoff and jitter, at most six at a time. Phoenix reads share one client that runs three at a time and shares identical requests made within 30 seconds (6 tests for the RPC layer).
- **Resume, never double-buy.** Before anything is sent the purchase is recorded (the tickets ordered and the token balances the wallet held before). If it stops, the page compares the wallet with that record: a ticket counts as bought only if the wallet received at least the minimum it ordered. **Finish my purchase** sends only the missing tickets, and shows what was bought, what is missing and the exact total paid. 6 tests cover it, including the half-landed and the already-complete cases.
- **Proven live** on the GitHub Pages site: with a debug hook failing after the first transaction, 2 of 5 tickets were bought ($7.96 paid), resuming bought only the other 3, and the total was $14.76, equal to the quoted maximum. A straight three-transaction purchase paid $15.46 against a quoted maximum of $15.46.

Still true: the saved record lives in the browser that made the purchase. If someone clears their storage mid-way, the tickets are in their wallet and visible on the Portfolio page, but the page cannot offer to finish. A resume re-sends the original minimum-output guard, so if the price has moved a lot the swap reverts instead of buying at a worse price, and the person re-prices from the builder.

### Found by the fresh-wallet walkthrough (W8 to W12, O3)

Run on the live GitHub Pages site with a browser that had never seen the app.

- **W8, first connect did nothing.** Choosing the Devnet Test Wallet selected it but left the page on "Connect wallet"; a second try worked. Cause: the wallet provider attaches its listeners to a newly selected wallet in an effect that runs after the button's own effect, so connecting in the same commit announced the connection to nobody. Fixed by connecting one tick later; verified on a cleared browser. This affected the first visit of every new user.
- **W9, stale balances.** The faucet added 1,000 mock USDC but the page kept showing 0, and a SOL transfer did not show up until a reload. Balances are now re-read every 12 seconds while the tab is visible and again 4 and 10 seconds after a faucet call.
- **W10.** On a ladder with strikes only on one side of the price (a 35-minute ladder is narrow) asking for the other direction showed "Something went wrong. No live ladder rungs at or above today's price." It is now a plain notice that says this ladder cannot build that hedge and what to try.
- **W11, mitigated.** pm-AMM's faucet gives mock USDC but its SOL drip is switched off, so a new visitor needs devnet SOL (about 0.05) from an external faucet, which can require a sign-in. The Buy panel says exactly this and links it. We funded the walkthrough wallet ourselves.
- **W13.** After the claim the report stayed on "Not settled yet": the claim burns the tickets and the report only looked up markets among tickets still held. It now looks markets up among all ladders of the last 30 days. Verified on the deployed site (settled, 2 of 5 tickets paid, result with and without the hedge). Reports for receipts older than 30 days would still show as unsettled.
- **W14.** One long link-button on the Perp lens pushed the page 47 pixels wider than a 375px screen. Buttons now wrap their label.
- **O3, settlement watcher chain.** GitHub keeps one pending run per concurrency group, and a newer pending run cancels the older. The 5-minute cron shared the watchers' group, so a cron tick could cancel the next link of a chained watcher. The cron now has its own group.

### New-visitor devnet SOL (W11, X1)

A "Get devnet SOL" helper appears in the wallet panel and the Buy panel whenever the wallet has under about 0.05 SOL: one line on why it is needed, a Copy-address button, and a link to faucet.solana.com as the fallback. When the capped drip is on and the wallet is eligible it also shows **Get 0.05 devnet SOL**. States: eligible (button), sent (confirmation, balance refreshes), already used ("this wallet has held devnet SOL before"), daily budget used up, pot empty, and unreachable. All of them keep the public-faucet link.

**Drip policy (`POST /api/drip`).** A dedicated wallet (`S9arpM1meS1dq73V2wvFNBLU2tGdkSeTC61cvavJkJr`), never the deployer, funded once with 1.0 SOL from the deployer (the deployer stays above a 2.0 SOL floor, which keeps the 1.1 SOL upgrade buffer safe). Its key lives in the Vercel environment only.

| Limit      | Value                                      | How it is enforced                                                                               |
| ---------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| Per wallet | 0.05 SOL, once                             | The wallet must hold 0 lamports and have no transaction history; read from chain, so no database |
| Per day    | 20 drips in 24 hours                       | Counted from the drip wallet's own successful transactions in the last 24 hours                  |
| Reserve    | Stops when less than 0.2 SOL would be left | Balance check before every drip                                                                  |
| Per IP     | 6 requests a minute                        | Best-effort, per serverless instance                                                             |

**Worst case.** The daily cap allows at most 20 x 0.05 = 1.0 SOL a day, and the reserve floor means the wallet can never pay out more than 0.8 SOL (16 drips) before it stops. So the most the drip can ever cost without a refill is **1.0 SOL of devnet SOL** (the wallet's whole budget); the deployer is never exposed.

**Abuse we considered.**

- Someone scripting fresh wallets can use up the 16 drips in minutes. The harm is a temporary loss of the free drip; the faucet link remains. We accept this.
- Sending 1 lamport to someone else's address makes it "not new", so it can no longer drip. That wallet can still use the public faucet.
- Two simultaneous requests for the same brand-new wallet can both pass the "not new" check before the first lands, paying twice (0.05 SOL extra). It is bounded by the daily cap.
- The check cannot tell a human from a script; there is no sign-in by design.

**Status.** Built and tested (6 policy tests); the drip stays off until `DRIP_ENABLED=1` and `DRIP_KEY` are set in Vercel. The per-IP limit of 6 requests a minute was documented here before the code had it (the drip shared the 120-a-minute bucket of the free reads); both drips now have their own 6-a-minute bucket.

### New-visitor mock USDC when the official faucet is capped (O5, X2)

The official pm-AMM faucet stays the primary way to get mock USDC. When it refuses with its rate limit or daily cap (HTTP 429, "the faucet hit its daily cap"), the wallet panel and the Buy panel add **Get mock USDC**, served by `POST /api/usdc-drip`. States: sent ("Sent 25 mock USDC", balance refreshes), already used, today's budget used up, pot empty, and unreachable.

**Where the money comes from.** The pot is $300 of mock USDC moved once from the liquidity wallet into the existing drip wallet (`S9arpM1m…`), whose key is already in the Vercel environment. The liquidity wallet's own key stays out of Vercel because it controls the ladders' pool positions; nothing in the pools is touched.

| Limit      | Value                                          | How it is enforced                                                                                                                                                         |
| ---------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Per wallet | $25, once                                      | The wallet must hold no mock USDC and its USDC account must have no transaction history (a purchase, a faucet grant or an earlier drip all leave history); read from chain |
| Per day    | 10 drips in 24 hours                           | Counted from the drip wallet's transactions in the last 24 hours that carry the `ballastline:usdc-drip` memo (the SOL drip's count skips them)                             |
| Reserve    | The pot never goes below $50                   | Balance check before every drip; it also stops if the drip wallet has under 0.01 SOL for the token-account rent                                                            |
| Per IP     | 6 requests a minute (shared with the SOL drip) | Best-effort, per serverless instance                                                                                                                                       |

**Worst case.** $300 pot minus the $50 reserve: at most **$250 of mock USDC** (10 grants) before it stops, plus about 0.002 SOL of token-account rent per grant (about 0.02 SOL in total) from the drip wallet. A refill is a deliberate manual step. The same abuse notes as the SOL drip apply: scripted fresh wallets can empty it in a day, and two simultaneous requests for one wallet can both pass, bounded by the daily cap. 9 policy tests, including one that drains a $300 pot and checks that exactly $250 goes out.

**Fresh empty wallet on the live site, 2026-12-07 (commit `d8ed4ba`).** Wallet `5ZaPcB8CwTWCzeXruEvUj2QQrKrqKd2CRymww21nqpZF`, created by the Devnet Test Wallet in a browser with no stored key. SOL drip: 0.05 SOL arrived. Official faucet: "The faucet hit its daily cap, try again in 10 h", and **Get mock USDC** appeared under it. Fallback: "Sent 25 mock USDC"; the balance showed 25 within 10 seconds without a reload. A second request from the same wallet returned `not_new`. Buy: protection against a fall for 3 SOL on the centred SOL ladder, three transactions (`5r2kGks7…`, `2g4yEDU4…`, `LbTd4GGT…`), paid **$17.62**, equal to the quoted maximum. Portfolio, after a full page reload (the wallet reconnected by itself, W17): three open tickets marked to market at $18.16, receipt saved, report pending settlement. Drip wallet afterwards: 0.849 SOL and $275 in the pot.

### Fresh empty wallet, end to end on the live site (2026-12-06)

Browser with cleared storage, `https://ace-coderr.github.io/ballastline/`, wallet `34CcFukia4LZqbBJK7mtk2J4GcZL9erKqfg1F7MDXTtC`, no SOL and no USDC.

| Step        | Result                                                                                                                                                                                                                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connect     | The first click on the Devnet Test Wallet connected (the W8 fix holds).                                                                                                                                                                                                                                                         |
| Helper      | The Buy panel showed "You need a little devnet SOL" with **Get 0.05 devnet SOL**, the faucet link and Copy address.                                                                                                                                                                                                             |
| Drip        | One click: "Sent 0.05 devnet SOL." The wallet held 0.050 SOL ten seconds later without a reload. The drip wallet went from 1.000000 to 0.949995 SOL (0.05 sent plus a 5,000-lamport fee).                                                                                                                                       |
| Faucet USDC | "Added 1000 mock USDC."; the balance on screen updated by itself within 10 seconds (the W9 fix holds).                                                                                                                                                                                                                          |
| Buy         | On the centred long-dated ladder: protection against a fall for 5 SOL, two transactions (`5zrB79kgJXy5pYbVSVCu2nvYrNnqyikxCcMDoCbpuHQNGKuWiX37s6TtnVtkcFqf4auaKcUoNuPfY4pqZzYGWqPn`, `2uhzYXfZs8HHRpzg1gNMxobvW7LQZTgtsnBRRb2MfmZuX8nfkQUqMBNjAARCSyume762XMykaNWNDqkj3zuypz7Q`). Paid **$13.41**, equal to the quoted maximum. |
| Portfolio   | Two open tickets of 24.99 each, marked to market ($14.91), receipt saved, effectiveness report pending.                                                                                                                                                                                                                         |
| Second drip | The same wallet asked again: `{"ok":false,"reason":"not_new"}`, nothing sent. A malformed address returns `bad_wallet`.                                                                                                                                                                                                         |

**Defects this run found, all fixed and re-run.**

- **E6, compute budget (high).** The first buy attempt failed with "Simulation failed" and the page offered "Finish my purchase" with 0 of 2 tickets bought and $0 paid (the resume safety net did its job). Reproducing the transaction showed the swap running out of compute: a swap on the deep, long-dated pools measured 704k and 749k units, while the packer budgeted 650k per swap. The plan now records the units each ticket's own pricing simulation used (plus 6%) and packs transactions by that number; the agent API's `build_hedge_tx` uses the same code. The earlier shallow-pool measurement (about 620k) had hidden this.
- **W15, default ladder.** SOL had fallen about 11% since the first long-dated ladder was created, so its strikes (55 to 75) sat far above the price and a fall hedge on it was one near-worthless ticket. The builder now defaults to the ladder whose strikes the pools price nearest 50%, and the person can still pick another expiry. A fresh ladder centred on the new price (50 to 70, ends 17 Dec 18:03Z) was created.
- **W16.** That bad plan showed "$0.00 maximum cost" with an enabled Buy button. Buy is now disabled, with an explanation, when a plan costs nothing or has no tickets.
- **O4, Vercel and the evidence branch.** The `evidence` branch has no `apps/api` directory, which is the Vercel project's root directory, so every evidence push made an errored preview deployment. The branch now carries a `vercel.json` (at the root and in `apps/api`) with `git.deploymentEnabled: false` and `ignoreCommand: "exit 0"`, and the publish script writes it on every snapshot. The first push to the branch after this produced no Vercel deployment at all (no status on the commit), while the same push before it had produced a failed one; the next real snapshot, at the 17 December settlement, will confirm it again. Main still builds (`Vercel success` on every main commit since).

### Commodity ladder launch, with checks before and after (2026-12-07)

Gold, oil (WTI) and copper ladders were created on Monday 7 December between 06:52Z and 07:03Z, inside the CME session (Sunday 23:00Z to Friday 22:00Z), each with 5 strikes and $100 per strike, expiring Tuesday 15 December about 15:02Z (the factory sets the expiry when it starts; 15:02Z is still more than an hour inside the session). Nothing was created on Sunday, when the commodity markets were closed and the ladders would have been centred on Friday's close.

**Before each ladder: is the live price fresh?** Every source the ladder settles on was read and judged by the same freshness rule the settler uses (Phoenix prices at most 120 seconds old, Pyth at most 300 seconds), the two settlement sources had to agree within the ladder's tolerance, and Phoenix had to report the market open.

| Asset  | Settles on                   | Prices at the check                    | Age                      | Agreement            | Result                  |
| ------ | ---------------------------- | -------------------------------------- | ------------------------ | -------------------- | ----------------------- |
| WTI    | Phoenix mark + Phoenix index | 84.13 / 84.23 (06:51:49Z)              | 0 to 1 s                 | 11.9 bps (limit 150) | Pass                    |
| Copper | Phoenix mark + Phoenix index | 5.5955 / 5.5937 (06:55:00Z)            | 0 s                      | 3.2 bps (limit 150)  | Pass                    |
| Gold   | Phoenix mark + Pyth          | 3765.4 / 3755.73 (Pyth from 06:00:36Z) | Pyth 3,050 s (limit 300) | 25.7 bps (limit 100) | **Fail: not created**   |
| Gold   | (retried after Pyth updated) | 3768.7 / 3768.665 (Pyth 07:00:40Z)     | Pyth 89 s                | 0.1 bps (limit 100)  | Pass, created at 07:02Z |

**After each ladder: is it centred?** Required: no rung under 5% chance, and the middle strike within about 3% of the live price.

| Asset  | Live price used | Strikes                      | Chances at creation (price at or above) | Lowest rung | Middle strike vs price |
| ------ | --------------- | ---------------------------- | --------------------------------------- | ----------- | ---------------------- |
| WTI    | 84.21           | 80, 82.5, 85, 87.5, 90       | 81.1, 63.8, 43.6, 25.5, 12.7%           | 12.7%       | 85 vs 84.21: +0.94%    |
| Copper | 5.5957          | 5.2, 5.4, 5.6, 5.8, 6.0      | 89.5, 72.9, 49.5, 27.0, 11.6%           | 11.6%       | 5.6 vs 5.5957: +0.08%  |
| Gold   | 3766.8          | 3600, 3700, 3800, 3900, 4000 | 82.6, 64.5, 42.8, 23.5, 10.6%           | 10.6%       | 3800 vs 3766.8: +0.88% |

Markets: WTI `4ypJscj8…`, `ABnfpnei…`, `E78vTKLV…`, `7Eq3jV4R…`, `B59pxvBY…`; copper `CgivdbDa…`, `7p6QYPZx…`, `AnQUzjjw…`, `4VaVWC9m…`, `EwYa5gJ6…`; gold `Gbcetmx1…`, `FcGG3xfy…`, `FEmiRsEB…`, `4msAp9p2…`, `E2iws34Y…` (full addresses on the Markets page and from `list_ladders`). WTI and copper settle on the weaker Phoenix-only pair (mark and index come from the same exchange); gold settles on Phoenix and Pyth.

**Test buys on the live site** with a fresh Devnet Test Wallet (`gvZt33ozgRtNp2B6mkVqcX8vu2AGmkDxf6EhBzUAxnZ`): the drip sent 0.05 SOL; the pm-AMM faucet refused ("daily cap, try again in 12 h", O5), so the wallet was given 60 mock USDC from the liquidity wallet. Fuel (200 litres, against a rise): $2.66 paid, equal to the quoted maximum, 3 tickets. Copper (31% of 100 kg, the size the page suggested to keep impact under 15%): $5.68 paid, equal to the maximum (`7NX2Esip…`, `3hJh6xSG…`). Gold (the suggested share of 50 g, against a fall): $10.36 paid, equal to the maximum (`3TkusArE…`, `79CBZVu1…`). Home showed the live ladder count rise from 4 to 5, and the Hedge Builder chose each asset's ladder (for SOL, the better-centred of the two).

- **W17.** After a reload the Devnet Test Wallet showed "Connect wallet" again, so every page load needed a new click. The provider now reconnects that wallet on load (its key is in the browser, so no popup); Phantom and Solflare still connect only on a click.
- **O5.** The official pm-AMM faucet has a global daily cap. When it is reached, the Buy panel shows the faucet's own message ("try again in 12 h"); a visitor then had to wait. Nothing in this project can raise that cap; a capped $25 fallback now covers brand-new wallets (see "New-visitor mock USDC" above).
- **G1.** At 06:51Z Pyth's gold price was 51 minutes old; it next updated at 07:00:40Z, about hourly in the Asian session. If Pyth has not updated within 5 minutes of the 15:02Z expiry (a US-session time, when it usually updates more often), the gold markets cannot auto-finalise and the 2-of-3 resolver set settles them, as designed. Copper and WTI do not depend on Pyth.
- The planned-launch list (`config/schedule.json`) is now empty, and an empty list means "nothing planned" (it used to fall back to a built-in copy with old dates).

## Agent API (MCP and x402)

Deployed at `https://ballastline-api.vercel.app` (Vercel functions built from `apps/api`).

- **Anonymous access.** Checked from a clean client: `/api/health`, `/mcp` (initialize, tools/list, tool calls) and the REST routes answer without any Vercel login; CORS allows the Pages origin.
- **A1.** Payments follow the x402 v2 Solana `exact` scheme, with the server as its own fee payer (no third-party facilitator, because the pm-AMM mock USDC is not Circle's). The server verifies the payment, **runs the work, and only then submits the payment**. A failed call, such as "no live ladder", is never charged; this was observed on the live deployment.
- **A2.** The fee payer's SOL is the only thing at risk, and a crafted transaction cannot reach it. The server rejects any transaction where the fee payer appears in an instruction, where more than one token transfer matches, where the mint, destination, payer account or amount is wrong, where the compute limit exceeds 400,000 or the price exceeds 50,000 micro-lamports, where any program outside compute-budget, SPL Token (`TransferChecked` only) and Memo appears, or where simulation with signature checks fails. 15 tests cover each case. The fee-payer key lives only in the Vercel environment and holds 0.05 devnet SOL.
- **A3, accepted.** Two simultaneous requests carrying the same payment could both pass verification on different serverless instances; settlement refuses duplicates on chain, but the loser of a race can still get one answer. The data is public market data and the price is one cent of mock USDC.
- **A4, accepted.** The request limiter is per instance and best effort. Real cost control is that expensive answers are paid and the rest are reads.
- Paid calls recorded on chain: `2e97YBST…` (local) and `3R1hDZMX…` (Vercel, over MCP).

## Operations

- **O1.** GitHub's schedule did not fire for more than four hours. Fix: every factory run starts a settlement watcher (a manually dispatched workflow that checks every 45 seconds for the ladder's lifetime). A job can run about six hours, so `settle.yml` now takes `chain_until` and starts its own successor, which covers long-dated ladders. The 5-minute cron remains only as a backstop.
- CI failed twice early (Prettier, then `cargo fmt`). A pre-push hook now runs formatting, lint, types and `cargo fmt`. CI and Pages were green on every push since.
- **Keys.** The settler upgrade key is never in CI. CI holds the factory, liquidity and settle-bot keys; Vercel holds the API fee-payer key. All are devnet keys; none is in the repository.
- **O2.** Devnet SOL (about 0.035 per market, 1.1 refundable for a program upgrade) and mock USDC are the constraints. The factory refuses early when funds are short rather than failing halfway.

## What is real, what is mocked, what you must trust

| Real                                                                                                                                                | Mocked or devnet                                   | Trusted                                                                                                                 |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Phoenix mark prices, funding and candles; Pyth push-oracle prices; pm-AMM trading and settlement transactions; the settler program and its evidence | All money (pm-AMM mock USDC); the network (devnet) | Factory key; 2-of-3 resolvers; settler upgrade key; pm-AMM (unaudited); the proposer's attestation, bounded by disputes |

## Remaining before submission

Long-dated ladders cover the judging window: gold, WTI and copper end 15 December 15:02Z and two SOL ladders end 17 December, with a chained settlement watcher running until 17 December 14:00Z (pages and tools say "no live ladder right now" if none is live). Still open: test Phantom and Solflare (W3); scale the bond with market size (S2); the faucet cap (O5) is outside our control.
