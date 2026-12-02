# Ballastline Settler

An Anchor program that becomes the `authority` of every Ballastline market on the PREDICT pm-AMM and resolves each one through a bonded, disputable process. The rules are fixed when the market is created.

Program ID (devnet): `CgUmirq6x7UarksmdamirY1x7JrVkcdKaFSwzNkT2Fh6`. Upgrade authority: `6j24VVFUJBGQTuiZDsMugMk358ZBczNUHN7bkZ9P1HVo` (a single devnet key; see the trust model below). All addresses: [`config/devnet.json`](../config/devnet.json). Source: [`programs/settler`](../programs/settler).

## Why it exists

pm-AMM's `resolve_market` is authority-only, and a market's authority cannot be changed after creation. Left alone, whoever created a market decides the outcome. The settler creates each market itself (CPI to `initialize_market`, signing with its `["authority"]` PDA), so the only way to resolve is through the settler's rules.

## State

| Account            | Seeds                       | Purpose                                                                                            |
| ------------------ | --------------------------- | -------------------------------------------------------------------------------------------------- |
| `authority` (PDA)  | `["authority"]`             | `authority` of every market; signs `initialize_market` and `resolve_market`. System-owned.         |
| `MarketRules`      | `["rules", pm_market]`      | Underlying, strike, comparator, expiry, sources, tolerance, window, bond, resolver set. Immutable. |
| `Settlement`       | `["settlement", pm_market]` | The single live proposal (and dispute) for a market.                                               |
| Bond vault (token) | `["bond_vault", pm_market]` | Holds bonds; owned by the `Settlement` PDA.                                                        |

## Instructions

| Instruction        | Who                  | When                                        | Effect                                                                                    |
| ------------------ | -------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `register_market`  | Factory key only     | Before expiry                               | Creates the pm-AMM market (PDA authority) and the immutable rules.                        |
| `propose`          | Anyone, posts bond   | At or after expiry                          | Attests to two source prices and an outcome; outcome must match the prices if they agree. |
| `dispute`          | Anyone but proposer  | Strictly inside the window                  | Posts a matching bond and the opposite outcome.                                           |
| `finalize`         | Anyone               | After the window, undisputed, sources agree | Resolves the pm-AMM market, returns the proposer's bond.                                  |
| `escalate_resolve` | 2 of the 3 resolvers | Disputed, or sources disagree               | Resolves the market. In a dispute the winner takes both bonds.                            |
| `refund_stalled`   | Anyone               | 7 days after a dispute / disagreement       | Returns every bond, closes the settlement so a new proposal can be made.                  |

Outcome rule: the reference price is the average of the two attested prices. `Above` means YES when it is `>=` strike. `Below` means YES when it is `<` strike. Sources agree when the two prices are within `tolerance_bps` of their average; when they do not, auto-finalize is disabled and only the resolver set can settle.

## Trust model (also in the README)

| Trusted                                                 | Why it matters                                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Factory key (`MARKET_CREATOR`, compiled in)             | Chooses which markets exist and their rules. Cannot change a rule later or pick an outcome. |
| Resolver set (2 of 3, per market)                       | Final say on disputes and on source disagreement. Published in each market's rules.         |
| Settler upgrade authority (deployer key)                | Can replace the program. Post-hackathon plan: multisig plus timelock, then renounce.        |
| pm-AMM program and its upgrade key (PREDICT, unaudited) | Holds all trading funds. Out of our control.                                                |

Known limits: a stalled resolver set can freeze a disputed market for up to 7 days; after that bonds are refunded but the market stays unresolved until someone proposes again. Rotating the factory key requires a redeploy.
