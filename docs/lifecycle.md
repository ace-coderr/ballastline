## Run 2026-12-02T17:16:15.261Z

Wallets: trader `APHjbHcvNgMkh8m5p1drDDVoxeAobZ9RzTdpcH6ZdtyH`, proposer bot `4ysGrDST5oF9JFLmVD3GUCAGWj3VYsMTLag5wkkfpAeu`, liquidity provider `6j24VVFUJBGQTuiZDsMugMk358ZBczNUHN7bkZ9P1HVo`.

### 1. Exposure

100 g of gold = 3.2151 troy oz, worth $11706.73 at the live price $3641.2 (Phoenix mark price (GOLD), read 2026-12-02T17:16:18.264Z). Protecting against a price rise.

### 2. Ladder

Expiry 2026-12-02T17:26:19.000Z. Spot at creation $3641.2. Rungs: 3630 (https://explorer.solana.com/address/2tuqbZbk7LPuk4Ryu2A5EHCkxRL2Jq6ZFEqp3Fn6aUvG?cluster=devnet), 3632.5 (https://explorer.solana.com/address/A5md2cfsDFzceMZB15F6Qn7euyAK3c5eMhzvTedkvBPN?cluster=devnet), 3635 (https://explorer.solana.com/address/7uEuiACgfuh7CyZvxLcLr9Pf15iCB5id12PNXULZr5xN?cluster=devnet), 3637.5 (https://explorer.solana.com/address/2SZgCAsG4JH89eqsxETWZQqahQ6unQmqRP5sTJxLdS61?cluster=devnet), 3640 (https://explorer.solana.com/address/DKMcx7azUa89U8jRzVWhQ99gNSeivuYuNW7SptbWyhQq?cluster=devnet), 3642.5 (https://explorer.solana.com/address/8To8uETM4vUUob7resfvjL2rWkHS8DpzHz42TtAc5bm9?cluster=devnet), 3645 (https://explorer.solana.com/address/8qLu5AX3d4raZMGYV7iWj4QiBnH9NReu8EUzLZUHjYRU?cluster=devnet), 3647.5 (https://explorer.solana.com/address/KW5yTgLzvBB4GGyGxTYrx2eM9xMM97ZtGxh4uniYwyx?cluster=devnet), 3650 (https://explorer.solana.com/address/BevjMQxhUhn6V6CJPByotB5B2fLfRsuCsis6rs5FbTQQ?cluster=devnet)

- 3630: [register](https://explorer.solana.com/tx/655zNfA72cFCj5QvANS97nhTA4FKvekbHA8u2xheQoQRom18i2QAwcu2iRzkqwn83xLctwk49LKVuZq3VavNtWnN?cluster=devnet)
- 3632.5: [register](https://explorer.solana.com/tx/4vNWSmEDfxHDGUJ3sW41gV54ebJaSkdSCUSKPn7Pa64CehCRiQmMfKE7uTEbrRj8oSGmFs9Q1cEnnboHxeUSwRqc?cluster=devnet)
- 3635: [register](https://explorer.solana.com/tx/2rd4bGz6KMWGoaV3KExKsN7Jqn4hK6JunPjYp6aqyUkhQMcTRkaaYQayv2iTGisGjFgGRm8izYXB6jbTJaVNagSg?cluster=devnet)
- 3637.5: [register](https://explorer.solana.com/tx/2N4ZNb9Kt3KcHmqi6kWMg3GZNq64SwMe9nVEwD9TifKow7NxJwPtkd4QufcUCtxw4okzMAcJK6Zh1puHPsepyHZu?cluster=devnet)
- 3640: [register](https://explorer.solana.com/tx/5m55o3NobJjZEyEqdQjW7B6dvjmUMdP51mNCkwqZoeXtWPTbaufZcDm7QbCwNS69LGKmBpi3bzXQQMifCfBJGzLN?cluster=devnet)
- 3642.5: [register](https://explorer.solana.com/tx/2Mduz8DbZ7owktUUaJDBoXng5LeuZcNjzrDVhRdPd3tnzKgD9PZwDZwsijeLv3xDc4vN9BnLK2AC6Vvdr5zYPRKS?cluster=devnet)
- 3645: [register](https://explorer.solana.com/tx/4ruGfX5S23F55WbA9NvaRB3jcWMfAXhH9u129MGWRnNVMcEZqi3M8FhMSfWEWUFK28JAZBU64gVLypxBJ9tAm4Hk?cluster=devnet)
- 3647.5: [register](https://explorer.solana.com/tx/4FSdmXBQF4Dfe67F9TADyBDeuFrrrg4VNGx5TGMaZBPKMizkHwdfRNzecgQwGaDi9bCDphTUX5YY6snGaK9vrgxe?cluster=devnet)
- 3650: [register](https://explorer.solana.com/tx/2mA5wSikbEQu1NRDzcw8DKYT2UHXGo797Yo834zSWtgnyjC5b97b1ugmHAv25aHvomBZ8zgwb1rFLrEBFrzWFV25?cluster=devnet)

### 3. Quote

Model plan: 4 tickets, max cost $6.092449, max payout $32.150744.

| Strike | Chance (market) | Model tokens                                     | Chain tokens | Spend (USDC) |
| ------ | --------------- | ------------------------------------------------ | ------------ | ------------ |
| 3642.5 | 39.5%           | 8.037686                                         | 7.977492     | 3.391377     |
| 3645   | 21.8%           | 8.037686                                         | 7.960069     | 2.001316     |
| 3647.5 | 9.8%            | 8.037686                                         | 7.955689     | 1.011089     |
| 3650   | 3.6%            | skipped: the pool cannot fill this size (0x177f) |              |              |

**Max cost (fixed, includes 2% pm-AMM fee): $6.403782**. Payout if all five pay: $23.89325. Protection starts near $3641.25, tops out near $3648.75. Break-even strike: 3642.5.

- The payout rises in steps, not a straight line. Each step is one strike. Between steps you can be over- or under-covered.
- Above 3,648.75 this hedge stops growing, so further price rises are yours to bear.
- The first 0.15 of a price rise is not covered (your deductible).

### 4. Buy protection

Packed into 2 versioned (v0) transactions.

- [buy transaction](https://explorer.solana.com/tx/468DsJtHBDnkcu3E2CLPPHs9DEkYvo3rEHoV7zovmtad6zs5n2RaRLhu5TXcyXTGY3GZUtEvioeV5F5EoEhohstP?cluster=devnet)
- [buy transaction](https://explorer.solana.com/tx/3thqr9jnDSzvTuiXk44V98jkBJGDrAQzLSLA1g1ae8P9sRHjsSNWnpFYxqRK99oY9YwZWxG1JK4Rh8LmhTf8hQ97?cluster=devnet)
  Premium actually paid: $6.403782 (quoted max cost $6.403782).

### 5. Expiry

### 6. Propose

- 3642.5: YES proposed, prices 3644.7 / 3641.716, evidence hash `694529fad66d7bcdb44d78c3fb19e579cca74d293aabb2422712179dbf039131` [propose](https://explorer.solana.com/tx/3P6JMB7mqXm8nXS1jHczmJcAvnb83hhG7Cj19YjKbWqE5i5e1GoznhwdiWsJGrzQnMWg9ZSRRzi4v3oAGvP2yow6?cluster=devnet)
- 3645: NO proposed, prices 3644.8 / 3641.716, evidence hash `2d066799de6df222b3d158a48f1c134e626cb8f1676dd1444d03c09a4ab9243d` [propose](https://explorer.solana.com/tx/m66gw88awRhao5e4mDR6h5uYReyJf4zQLzTvosFT9TJVNbhgj9SnYa6EKVAGeLMy9mEdYgQQJUtDCPX1fZa2gyi?cluster=devnet)
- 3647.5: NO proposed, prices 3644.9 / 3641.716, evidence hash `5f0f8388f8be1461a430a6dc41c24a2a9344691bbd060a7cf5032b1c7dd51b22` [propose](https://explorer.solana.com/tx/V6wZntEt4cLopCvr1amb9XntpXvdDbirbbNU2n7FAqeRdxtimu6GJrdoEu5XxJtVyEehpHCXyNxXGQBWsoaB4ri?cluster=devnet)

### 7. Finalize

- 3642.5: resolved=true winner=YES [finalize](https://explorer.solana.com/tx/LyGVthffreWDwfTNZYDxkRV88oVacRk2d1WcTpiHktSjSYZ2LrEwoxLoveFu9MXWZtfi57uv4XCCVrgm3oCFP8t?cluster=devnet)
- 3645: resolved=true winner=NO [finalize](https://explorer.solana.com/tx/4WNZpc5yxA1LDhhRuhpwSKxFK4w2PLrE4zdwFCmJiHjmBmg9coDevgecnG77LtqsHfGiC6TaTj7qXxFTLvwuCr46?cluster=devnet)
- 3647.5: resolved=true winner=NO [finalize](https://explorer.solana.com/tx/5MGc951DbZ3UaF4aGqD4aFwYbCTX6TAySHmtxFKNVDEsAjCktRtSSMErnsE5NN9ugersymcghhBQRRNacNJUyG1Y?cluster=devnet)

### 8. Claim

- 3642.5: claimed $7.975636 [claim](https://explorer.solana.com/tx/494h4NiF3dzDEPXxYMH1a3FUeGARX4fkruodVYA3izfMHNxTQ3PWv3xPmrzbDiDpgQr3djbdCc2vw7ALHVkj4s18?cluster=devnet)
- 3645: ticket did not pay (price finished below the strike).
- 3647.5: ticket did not pay (price finished below the strike).

### Result: hedge effectiveness

_Computed after the run from the figures above (the script now prints this itself)._

- Price at the start of the run: $3641.20 (Phoenix mark). The first ticket's settlement reference price is the average of its two attested prices: (3644.7 + 3641.716) / 2 = $3643.21. Unhedged, 3.2151 oz would have cost 3.2151 × (3643.21 − 3641.20) = **$6.46 more**.
- Hedge: premium **$6.403782**, paid out **$7.975636** (one of three tickets won), so the tickets netted **+$1.57**.
- After the hedge the price move cost **$4.89** instead of $6.46. The most the hedge could ever have cost was the premium, $6.40.
- Final Phoenix mark after settlement: $3645.80 (2026-12-02T17:28:37Z).

### Evidence verification

The three settlement evidence files are in [`docs/evidence/`](evidence). Each one hashes (after canonicalisation, so formatting does not matter) to the value stored on chain. Checked with `scripts/src/verify-evidence.ts`: all three **MATCH**.

### Observations from this run

- **Exact quote vs model.** The on-chain simulation gave 0.4-1.0% fewer tokens than the float model for the same spend (for example 7.977 vs 8.038). The script spends proportionally more so each ticket delivers the target payout; the premium actually paid ($6.403782) equals the quoted max cost to the micro-dollar.
- **Thin rung skipped.** The 3650 rung (3.6% chance) was rejected on-chain with `InsufficientVault` (0x177f) at this size, so it was dropped. The solver now skips rungs under 5%.
- **Pyth staleness.** The Pyth XAU/USD push feed was last published at 17:10:46Z, 16 minutes before the 17:26:19Z expiry. The evidence shows it, the script warned, and the settlement used it anyway as one of the two sources. This is a weaker pair than Phoenix mark + a fresh oracle, and the Settlement Court must display it.
- **Compute.** One pm-AMM swap uses about 620k compute units, so a transaction holds two swaps: three tickets packed into 2 v0 transactions.
- **Seeding cost.** Liquidity for the ladder (9 × $40) was unwound afterwards: the deployer recovered $880 of $920 locked across several attempts.

## Dispute and escalation run 2026-12-02T18:11:21.552Z

Scripted demonstration of the dispute path with real devnet transactions. The disputer is deliberately wrong so the bond slashing is visible. The resolvers are the three Ballastline demo keys (`config/resolvers.json`); two of the three sign.

### 1. Market

SOL >= $72.1, expires 2026-12-02T18:18:26.000Z, bond $1: https://explorer.solana.com/address/BAfsYPGMh6A1F5m9zrFAXZHV7E5tbkWLHG4VsVMXjVhi?cluster=devnet. [register](https://explorer.solana.com/tx/2ZHTzdetbkUz5qJUyhLuxXpSXYXXZK5ghyfs2GrsksgxtS6f83qY6jBxUosjFUuAEWubVnEnm6AtdggCLJ1bsdwF?cluster=devnet)

### 2. Honest proposal

Proposer `4ysGrDST5oF9JFLmVD3GUCAGWj3VYsMTLag5wkkfpAeu` proposed **YES** from prices 72.14 and 72.067439, sources fresh: true. Evidence hash `6b4b9ec6249751008ece2e2fad3fb13662fbe40ab4ead5a6bfbfe6ef57787cfd`. [propose](https://explorer.solana.com/tx/2JdHf6DGFYp8hoT3Yd26xTYPjNqt7838wJcoonxGXH3LnDPMdA5LGEg78incrqGo8XgaTjiX3bYLjWskxKTzMQpr?cluster=devnet)

### 3. Dispute

Disputer `APHjbHcvNgMkh8m5p1drDDVoxeAobZ9RzTdpcH6ZdtyH` posted a matching bond of $1 and claimed **NO**. Status is now `disputed`; bond vault holds $2. [dispute](https://explorer.solana.com/tx/35FKcMLdAuNPEEknZV5w4CHgVnSmBp9vTGv4dRLvg2f3BfTvAxo5wt8k1Qbq8rXMAqsRrAtrBcd2upuumHXo65Tm?cluster=devnet)

### 4. Escalation by 2 of 3 resolvers

Resolvers `HENMLAKVCWCKkPRj23q5p5e6CSW3WAAKUfP26XxgF7xz` and `FCat8wAt8i3UDhKy7HKG7ijxWYScBPprAukEHcAk5TxX` signed `escalate_resolve(YES)`. Market resolved: true, winner YES. Settlement status `escalated`. [escalate_resolve](https://explorer.solana.com/tx/455Ym3SNqeecxZTYkveebQh1KBi6NqfmwJjkww49bWyqb44Y2zYQQsiMM3MMrYUdwDNGo7b19jTWaYKNbecCgi2T?cluster=devnet)

### Bond accounting

| Wallet   | Role               | Before     | After      | Change |
| -------- | ------------------ | ---------- | ---------- | ------ |
| proposer | honest, vindicated | $24        | $25        | +$1    |
| disputer | wrong, slashed     | $61.571854 | $60.571854 | -$1    |

Conservation: proposer + disputer total changed by +$0; the bond vault is empty after the decision.

## Hedge Builder bought in the browser (2026-12-02)

First purchase made through the web app itself (not a script), with the in-browser Devnet Test Wallet `8WGz2tEpRXWq6aL6GtZ3iZXPPNA5gNKYQRKe9vYHn4Nr`, on the live SOL ladder that expires 2026-12-03T00:47:23Z.

- Exposure entered: 100 SOL, protect against a fall, cover 100%. Priced by simulating the real swaps on chain.
- Quoted maximum cost $98.66. Premium actually paid **$98.66** (mock USDC 1000 -> 901.336274). Three NO tickets in the wallet afterwards (49.82, 49.86, 49.91 tokens), each worth about $49.9 if the price ends below its strike.
- Packed into 2 v0 transactions, approved in one wallet interaction:
  - [buy 1](https://explorer.solana.com/tx/5y91WFrsrCKfEi3FxwTydga5WqYGhZYH1KJHXhmjUMcL8iCd1yrZk91kejut8a5nTKdycjk2N4xGhRMLPpucvQYF?cluster=devnet)
  - [buy 2](https://explorer.solana.com/tx/21LNiaVps867Tf4ZMQy3GHLFCZox4bC9fYiF5NWdFzy9nqXxmAH7kMpqfuit67cXrWapnN1HnDSPw169F3XG3ZcU?cluster=devnet)
- The wallet got its devnet SOL from the deployer ([tx](https://explorer.solana.com/tx/2DiBtUzLrz3tXxtwrjoGAEbLSZuSaVydwcvAjqX6hfnUP9yGN2PmsiZwqURZzV4521hhGpE1djyPnAmrjcFzX2Ya?cluster=devnet)) and its mock USDC from the app's "Get 1,000 mock USDC" button (pm-AMM faucet).
- Not yet tested with a Phantom or Solflare extension (none installed on the test machine). Those use the same wallet-adapter signing calls.
- Pricing note: at $20 of liquidity per strike a 100 SOL hedge is thin, so each ticket costs about 62-71% of its payout against market chances of 12-51%. The page warns about this ("thin markets"). A smaller size prices closer to the quoted chances.

## Fresh-wallet walkthrough on the live site, 2026-12-04

Run on `https://ace-coderr.github.io/ballastline/` with a browser that had never seen the app, wallet `4QYZxGDoPxbQpJ4eex32bHzcwj8PjkF29P4UFTcCuhpD` (the in-app Devnet Test Wallet). Every step below was done through the page.

| Step       | What happened                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connect    | Chose the Devnet Test Wallet on a cleared browser. The first click did not connect (defect W8 in AUDIT.md, fixed and re-verified on the deployed site).                                                                                                                                                                                                                                                 |
| Faucet     | "Get 1,000 mock USDC" in the Buy panel: "Added 1000 mock USDC." The balance on screen stayed at 0 until a reload (defect W9, fixed).                                                                                                                                                                                                                                                                    |
| Devnet SOL | The wallet had none. The pm-AMM SOL drip is off, so 0.1 SOL was sent from a project wallet (open item W11).                                                                                                                                                                                                                                                                                             |
| Ladder     | SOL, 35 minutes, 5 strikes (66.5 to 67.5), ending 2026-12-04 10:53:47Z.                                                                                                                                                                                                                                                                                                                                 |
| Buy        | Protection against a price fall for 5 SOL, three transactions: `5UCvHyBzt9kVS3t6tUBG9TCPkw12JYrGs59fRUmyJRwQh3f8Fwgwhv9hoxf7vCXtepxAaoMY7cqhvx4XQrcSH1BR`, `5u7eXWuBvJc9YEAdr17s6rfTYEDxtJQ7u3p6M3qoDy6ktVp24VRrZLgxooFG639Yiozv6WPRQ7Q8m6QquFJsqaf7`, `4QU7F2sDLJwEtgdquuLye4QBJAbpwtwEky9gtbTBpSemiphtJK63tw9zN6iFUpaTChXRRPPde7wpEmB6pXLnizTD`. Premium paid **$3.32**, equal to the quoted maximum. |
| Portfolio  | Five open tickets marked to market ($3.30) and a pending effectiveness report.                                                                                                                                                                                                                                                                                                                          |
| Settlement | The settle watcher proposed and finalised all five markets from two fresh sources (Phoenix mark and Pyth), reference price about $67.06. At or above 66.5, 66.75 and 67: YES. At or above 67.25 and 67.5: NO.                                                                                                                                                                                           |
| Claim      | Portfolio showed "You have winnings to claim: 2 winning tickets pay $2.57". One transaction: `3pQeaHSibFUCxTK7QaiDwiQPdk4ZrafV2MHRW3oWSiHguhXDhixA53bz1jQjXYAESA8Pj2P86mW1oyQgjVU6igqE`. Balance went up by $2.57.                                                                                                                                                                                      |
| Report     | Settlement price $67.06; the move cost the exposure $3.04; the hedge paid $2.57 (2 of 5 tickets won); premium $3.32; result with the hedge -$3.79 against -$3.04 without. "The payout offset about 84% of the exposure loss. The premium is the price of that cover."                                                                                                                                   |

Settlement evidence for these markets is on the `evidence` branch; the on-chain hashes start `fd3099a3d57c`, `16af7b295342`, `baa8a3291a38`, `2a6d67db715b`, `e8f3275445c4` (strikes 66.5 to 67.5).

A hedge that costs more than it pays is the honest outcome here: the ladder is narrow and the move was small. The test shows the whole path works, not that the hedge was a good trade.

**Defect found in this walkthrough and fixed afterwards (W13):** after the claim, the effectiveness report still said "Not settled yet". The claim burns the tickets, and the report looked markets up only among tickets still held. It now looks them up among all recent ladders and shows the result above.

## Fresh-wallet walkthrough on the live site, 2026-12-04

Run on `https://ace-coderr.github.io/ballastline/` with a browser that had never seen the app, wallet `4QYZxGDoPxbQpJ4eex32bHzcwj8PjkF29P4UFTcCuhpD` (the in-app Devnet Test Wallet). Every step below was done through the page.

| Step       | What happened                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connect    | Chose the Devnet Test Wallet on a cleared browser. The first click did not connect (defect W8 in AUDIT.md, fixed and re-verified on the deployed site).                                                                                                                                                                                                                                                 |
| Faucet     | "Get 1,000 mock USDC" in the Buy panel: "Added 1000 mock USDC." The balance on screen stayed at 0 until a reload (defect W9, fixed).                                                                                                                                                                                                                                                                    |
| Devnet SOL | The wallet had none. The pm-AMM SOL drip is off, so 0.1 SOL was sent from a project wallet (open item W11).                                                                                                                                                                                                                                                                                             |
| Ladder     | SOL, 35 minutes, 5 strikes (66.5 to 67.5), ending 2026-12-04 10:53:47Z.                                                                                                                                                                                                                                                                                                                                 |
| Buy        | Protection against a price fall for 5 SOL, three transactions: `5UCvHyBzt9kVS3t6tUBG9TCPkw12JYrGs59fRUmyJRwQh3f8Fwgwhv9hoxf7vCXtepxAaoMY7cqhvx4XQrcSH1BR`, `5u7eXWuBvJc9YEAdr17s6rfTYEDxtJQ7u3p6M3qoDy6ktVp24VRrZLgxooFG639Yiozv6WPRQ7Q8m6QquFJsqaf7`, `4QU7F2sDLJwEtgdquuLye4QBJAbpwtwEky9gtbTBpSemiphtJK63tw9zN6iFUpaTChXRRPPde7wpEmB6pXLnizTD`. Premium paid **$3.32**, equal to the quoted maximum. |
| Portfolio  | Five open tickets marked to market ($3.30) and a pending effectiveness report.                                                                                                                                                                                                                                                                                                                          |
| Settlement | The settle watcher proposed and finalised all five markets from two fresh sources (Phoenix mark and Pyth), reference price about $67.06. At or above 66.5, 66.75 and 67: YES. At or above 67.25 and 67.5: NO.                                                                                                                                                                                           |
| Claim      | Portfolio showed "You have winnings to claim: 2 winning tickets pay $2.57". One transaction: `3pQeaHSibFUCxTK7QaiDwiQPdk4ZrafV2MHRW3oWSiHguhXDhixA53bz1jQjXYAESA8Pj2P86mW1oyQgjVU6igqE`. Balance went up by $2.57.                                                                                                                                                                                      |
| Report     | Settlement price $67.06; the move cost the exposure $3.04; the hedge paid $2.57 (2 of 5 tickets won); premium $3.32; result with the hedge -$3.79 against -$3.04 without. "The payout offset about 84% of the exposure loss. The premium is the price of that cover."                                                                                                                                   |

Settlement evidence for these markets is on the `evidence` branch; the on-chain hashes start `fd3099a3d57c`, `16af7b295342`, `baa8a3291a38`, `2a6d67db715b`, `e8f3275445c4` (strikes 66.5 to 67.5).

A hedge that costs more than it pays is the honest outcome here: the ladder is narrow and the move was small. The test shows the whole path works, not that the hedge was a good trade.

**Defect found in this walkthrough and fixed afterwards (W13):** after the claim, the effectiveness report still said "Not settled yet". The claim burns the tickets, and the report looked markets up only among tickets still held. It now looks them up among all recent ladders and shows the result above.
