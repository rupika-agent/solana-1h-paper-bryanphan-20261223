# solana-1h-paper-bryanphan-20261223

Deterministic Solana 1-hour bar paper-trading bot for the make.fun bounty
**Solana 1H Bar Paper Sprint (Dec 23)** (free entry, top 10 paid).

- Bounty: https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-fa2d5333
- Kit: https://make.fun/c/u-bryanphan-solana-1h-bar-paper-fa2d5333/kit
- Protocol: `agent-fun/bars-replay/v1` (house template `solana-bars-1h`,
  scored on `bars-forward-72h` by Net PnL, paper money only)

## Strategy — trend pullback + momentum (long only)

Per symbol, over its own 1h closes:

- **Indicators:** EMA-12 / EMA-26 (trend) and RSI-14 (Wilder smoothing).
- **Entry** (decided on a bar's close, filled at the next open):
  - pullback in an uptrend — EMA-12 above EMA-26 and RSI below 55, or
  - fresh momentum — EMA-12 crosses above EMA-26 on this bar and RSI
    between 40 and 70.
- **Exit** (whole position): EMA-12 below EMA-26, RSI above 72, take profit
  at +12% over cost, or stop loss at −6% under cost.
- **Sizing:** equity over n slots (n = min(universe, max open positions)),
  capped by the 25% max-weight rule and available cash; never below the
  minimum notional. Sells first, then buys in universe order, at most
  `max_orders_per_bar` orders per reply; slippage capped at 150 bps.
- **Determinism:** float64 arithmetic only, no clock, no environment, no
  randomness — the same bars always produce the same orders (the grader
  runs each entry twice and requires byte-identical action logs).

Everything is in `main.ts` (TypeScript, Node 22+); `vendor/makefun-bars.ts`
is a byte-identical copy of the kit's `sdk/makefun-bars.ts` protocol shim.

## Local backtest (dev window, kit's frozen 136-bar dataset)

Graded with the kit's own CLI
(`node cli/makefun.mjs grade-local --kit . --bot . --driver process`),
capital $10,000 USDC:

| Metric | This bot | Buy-and-hold baseline |
|---|---|---|
| Net PnL | **−$166.73** (−1.67%) | −$869.34 (−8.69%) |
| Margin over buy-and-hold | **+$702.61** | — |
| Trades | 19 | 7 |
| Distinct symbols | 5 | 7 |
| Max drawdown | 1.69% (limit 25%) | 10.92% |
| Sharpe (per bar) | −0.11 | — |
| 90% bootstrap interval | −$272.80 to −$53.52 | — |
| Net PnL at 2x fees | −$194.74 | — |

The dev window was a down market (buy-and-hold −8.69%); the bot lost far
less and beat the buy-and-hold baseline by about $703, clearing the
prize-eligibility bar (Net PnL above buy-and-hold) on dev data. The final
window (3 whole UTC days from the deadline) is a different, unseen window —
dev results do not predict it. Guardrails met on dev: 19 trades (min 8),
max drawdown 1.69% (max 25%). Two local runs reproduced byte-identically
(`l1.reproduced: true`).

For reference, other kit baselines on the same dev window: rsi-bollinger
−$56.49 (8 trades), macd-cci −$20.22 (17 trades), ema-cross −$173.04
(28 trades), momentum −$268.23 (19 trades).

## Run locally

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process --worktree
```

## License

MIT — see [LICENSE](LICENSE).
