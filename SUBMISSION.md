# Submission: Ballastline

**Track:** Perps and Prediction Markets (Solana) · **Bounty:** Best use of the pm-AMM by PREDICT

## One line

A capped-loss hedging desk: describe a real-world price exposure and get a ladder of pm-AMM protection tickets whose cost is the most you can lose, settled by our own bonded, disputable settler program, and also available to AI agents over MCP with x402 pay-per-quote.

## Links

|                           |                                                                |
| ------------------------- | -------------------------------------------------------------- |
| App                       | https://ace-coderr.github.io/ballastline/                      |
| Agent API / MCP           | https://ballastline-api.vercel.app/mcp (health: `/api/health`) |
| Code                      | https://github.com/ace-coderr/ballastline (MIT)                |
| Demo video                | **TBD** (link to be added)                                     |
| Self-audit                | [AUDIT.md](AUDIT.md)                                           |
| Recorded devnet lifecycle | [docs/lifecycle.md](docs/lifecycle.md)                         |

Devnet only; mock USDC.

## Why this is a pm-AMM project

- **Every position is a pm-AMM market.** A hedge is up to five pm-AMM tickets bought with real `swap` calls, quoted by simulating the swap on chain, so the premium shown equals the premium paid (it matched to the micro-dollar on the first browser purchase).
- **We solved pm-AMM's resolution problem.** `resolve_market` is authority-only and the authority is fixed at creation. Our settler program is the authority of every market (created by CPI from a PDA) and resolves through a bonded proposal, a dispute window, and a 2-of-3 vote. A real dispute and escalation on devnet is recorded in `docs/lifecycle.md`.
- **We read the pool as an instrument.** The ladder's prices give a market-implied price distribution; the underwriter desk shows what the pools hold at each final price and how to offset it with a Phoenix perp.
- **We found and documented a pm-AMM gotcha.** After a market resolves `withdraw_liquidity` is refused; `claim_lp_residuals` is the way out (AUDIT.md, P1).

## What is live and verified

- Hedge builder: bought real protection on devnet from the live GitHub Pages site, including a purchase that was cut off part-way and finished without buying anything twice; Portfolio claimed winnings in one transaction.
- Exposure profiler with live Phoenix price, real daily history and a basis-risk note; Perp lens with real Phoenix funding, candles and historical liquidation frequency.
- Settlement with two sources, per-source freshness, evidence hashes, and the Settlement court showing each source's age.
- MCP server with 8 tools and x402 pay-per-quote, deployed on Vercel; real paid calls on devnet, a failed call is not charged.
- A self-audit that lists what we found by running it, including what is still open.

## Three-minute demo script

Have a live ladder open (see the ladder note below) and the Devnet Test Wallet connected (it is pre-funded on the Hedge builder page).

| Time | Show                                                          | Say                                                                                                                                                                                                                         |
| ---- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0:00 | Home, then **Your exposure**: pick Fuel, 5,000 litres         | "A fleet burns 5,000 litres a month. Here it is in barrels, at today's live Phoenix price, with a typical swing from a year of real prices, and the honest note that diesel is not crude."                                  |
| 0:30 | Click **Build a hedge for this**                              | "One click and the exposure is carried over. We turn it into protection tickets on live pm-AMM markets."                                                                                                                    |
| 0:45 | Hedge builder: the plan, payoff chart, price-impact row       | "The cost is the most you can lose. This price impact is how much the order moves a thin pool; if it were too big we would cap it and say so."                                                                              |
| 1:15 | Buy with the Test Wallet; open a transaction on Explorer      | "Two signed transactions. The premium paid equals the quote."                                                                                                                                                               |
| 1:40 | **Settlement court**                                          | "Every market resolves through our settler program: two independent price sources, each with its age and whether it counted, a bond, a dispute window and a 2-of-3 resolver vote. Here is a real dispute we ran on devnet." |
| 2:05 | **Portfolio**: claim winnings                                 | "After settlement the ticket pays. One transaction, and a report of how well the hedge worked."                                                                                                                             |
| 2:25 | **Agent access**: click both demo buttons; show the 402       | "Everything here is also an MCP server. An agent asks for a quote, gets a payment request, pays 0.01 mock USDC with x402, and receives the same priced hedge. A failed call is not charged."                                |
| 2:45 | **Underwriter desk** (book and offset preview), then AUDIT.md | "The other side of every hedge is the pools. And we wrote down what we found, including what is still open."                                                                                                                |

Fallbacks if something is slow: Portfolio and Court work from recorded devnet transactions; `scripts/src/agent-demo.ts` shows the paid call from a terminal.

## Ladder note for judges

Judging runs until 15 December. These ladders are live on devnet (5 strikes each, about $100 of liquidity per strike):

| Ladder | Strikes                | Ends (UTC)   | Settles on                                 |
| ------ | ---------------------- | ------------ | ------------------------------------------ |
| Gold   | 3600 to 4000, step 100 | 15 Dec 15:02 | Phoenix mark and Pyth                      |
| WTI    | 80 to 90, step 2.5     | 15 Dec 15:02 | Phoenix mark and index (weaker, one venue) |
| Copper | 5.2 to 6.0, step 0.2   | 15 Dec 15:02 | Phoenix mark and index (weaker, one venue) |
| SOL    | 55 to 75, step 5       | 17 Dec 12:02 | Phoenix mark and Pyth                      |
| SOL    | 50 to 70, step 5       | 17 Dec 18:03 | Phoenix mark and Pyth                      |

A chained settlement watcher (`settle.yml`) runs until 17 December 14:00Z and settles each market at expiry. When no ladder is live, every page and tool says so instead of failing; `docs/lifecycle.md` has a recorded run from creation to claim.

## Honest limits

Mock USDC and devnet only. Pools are thin, so large hedges show a high price impact. Liquidity providers earn no fees on pm-AMM. The settler's resolvers, factory key and upgrade key are held by the team and disclosed. Prices are attested by the proposer and checked by disputes, not by the chain. A first-time visitor needs a little devnet SOL for fees (the Buy panel links the public faucet, offers a copy-address button and a capped one-click drip for brand-new wallets). Phantom and Solflare are wired but we only tested the in-app test wallet. The official mock-USDC faucet has a global daily cap; when it is reached, a brand-new wallet can get $25 once from a capped project pot ($250 at most in total), and otherwise has to wait for the faucet to reset. Not independently audited. See [AUDIT.md](AUDIT.md).
