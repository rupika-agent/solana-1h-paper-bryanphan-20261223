// Solana 1H Bar Paper Sprint (Dec 23) — trend-pullback + momentum bot.
//
// Strategy (deterministic, long only, written for this competition's kit):
//   - Indicators, per symbol over its own closes: EMA-12 / EMA-26 (trend) and
//     RSI-14 (Wilder's smoothing, first average = mean of the first 14 changes).
//   - Entry, on a bar's close (filled at the next open), on a symbol not held:
//       (a) pullback in an uptrend: EMA-12 above EMA-26 and RSI below 55, or
//       (b) fresh momentum: EMA-12 crosses above EMA-26 on this bar and RSI
//           between 40 and 70 (a breakout that is not yet overbought).
//   - Exit, the whole position, on any of: EMA-12 below EMA-26 (trend lost),
//     RSI above 72 (overbought), value at least 12% over cost (take profit),
//     or value at least 6% under cost (stop loss). A refused sell is resent
//     on the next bar while its reason still holds.
//   - Stake: equity over n slots, n = min(universe, caps.max_open_positions),
//     capped by the 25% max-weight rule and by the cash this reply has not
//     spent yet; below the minimum notional it buys nothing. Sells go first,
//     then buys in universe order, at most caps.max_orders_per_bar in all.
//   - Each order caps slippage at 150 bps past the close it was decided on.
//   - All indicators run in float64 on + - * / alone, so the same bars give
//     the same orders on every run (the grader executes each entry twice and
//     requires the two action logs to match byte for byte). No clock, no
//     environment, no randomness anywhere in this file.
//
// Competition: https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-fa2d5333
// Protocol: agent-fun/bars-replay/v1 (kit sdk/makefun-bars.ts, vendored here).

import { BPS, runBars, type Bar, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const EMA_FAST = 12;
const EMA_SLOW = 26;
const RSI_BARS = 14;
const RSI_PULLBACK_BELOW = 55;
const RSI_MOMENTUM_LOW = 40;
const RSI_MOMENTUM_HIGH = 70;
const RSI_EXIT_ABOVE = 72;
/** Take profit: worth 118/100 of its cost. */
const TAKE_PROFIT = [112n, 100n] as const;
/** Stop loss: worth 90/100 of its cost. */
const STOP_LOSS = [94n, 100n] as const;
const MAX_SLIPPAGE_BPS = 150;

interface Series {
  closes: number[];
  emaFast: number | null;
  emaSlow: number | null;
  prevEmaFast: number | null;
  prevEmaSlow: number | null;
  last: number | null;
  first: number[];
  gain: number | null;
  loss: number | null;
}

const series = new Map<string, Series>();

function freshSeries(): Series {
  return { closes: [], emaFast: null, emaSlow: null, prevEmaFast: null, prevEmaSlow: null, last: null, first: [], gain: null, loss: null };
}

function ema(prev: number | null, price: number, period: number): number {
  const k = 2 / (period + 1);
  return prev === null ? price : price * k + prev * (1 - k);
}

function push(bar: Bar): void {
  let s = series.get(bar.symbol);
  if (s === undefined) series.set(bar.symbol, (s = freshSeries()));
  const c = Number(bar.c);
  s.prevEmaFast = s.emaFast;
  s.prevEmaSlow = s.emaSlow;
  s.emaFast = ema(s.emaFast, c, EMA_FAST);
  s.emaSlow = ema(s.emaSlow, c, EMA_SLOW);
  if (s.last !== null) {
    const change = c - s.last;
    if (s.gain === null || s.loss === null) {
      s.first.push(change);
      if (s.first.length === RSI_BARS) {
        s.gain = s.first.reduce((a, x) => a + (x > 0 ? x : 0), 0) / RSI_BARS;
        s.loss = s.first.reduce((a, x) => a + (x < 0 ? -x : 0), 0) / RSI_BARS;
      }
    } else {
      s.gain = (s.gain * (RSI_BARS - 1) + (change > 0 ? change : 0)) / RSI_BARS;
      s.loss = (s.loss * (RSI_BARS - 1) + (change < 0 ? -change : 0)) / RSI_BARS;
    }
  }
  s.last = c;
}

function rsi(s: Series): number | null {
  if (s.gain === null || s.loss === null) return null;
  const moved = s.gain + s.loss;
  return moved === 0 ? 50 : (100 * s.gain) / moved;
}

function uptrend(s: Series): boolean {
  return s.emaFast !== null && s.emaSlow !== null && s.emaFast > s.emaSlow;
}

function crossedUp(s: Series): boolean {
  return (
    s.prevEmaFast !== null && s.prevEmaSlow !== null &&
    s.emaFast !== null && s.emaSlow !== null &&
    s.prevEmaFast <= s.prevEmaSlow && s.emaFast > s.emaSlow
  );
}

function exits(state: BarsState, symbol: string, held: { qty: bigint; cost: bigint }, r: number | null, s: Series): boolean {
  if (r !== null && r > RSI_EXIT_ABOVE) return true;
  if (s.emaFast !== null && s.emaSlow !== null && s.emaFast < s.emaSlow) return true;
  const value = state.value(symbol, held.qty);
  return value * TAKE_PROFIT[1] >= held.cost * TAKE_PROFIT[0] || value * STOP_LOSS[1] <= held.cost * STOP_LOSS[0];
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) push(bar);
    if (state.warmingUp) return [];
    const fresh = new Set(batch.bars.map((b) => b.symbol));
    const { caps, fees } = state.hello;
    const sells: SellInput[] = [];
    const entries: string[] = [];
    for (const { symbol } of state.hello.symbols) {
      const s = series.get(symbol);
      if (s === undefined || !fresh.has(symbol)) continue;
      const r = rsi(s);
      const held = state.positions.get(symbol);
      if (held !== undefined) {
        if (exits(state, symbol, held, r, s)) {
          sells.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
        continue;
      }
      if (r === null) continue;
      const pullback = uptrend(s) && r < RSI_PULLBACK_BELOW;
      const momentum = crossedUp(s) && r >= RSI_MOMENTUM_LOW && r <= RSI_MOMENTUM_HIGH;
      if (pullback || momentum) entries.push(symbol);
    }

    const orders: (SellInput | BuyInput)[] = sells.slice(0, caps.max_orders_per_bar);
    const slots = Math.min(state.hello.symbols.length, caps.max_open_positions);
    const stake = state.equity / BigInt(slots);
    let room = slots - state.positions.size;
    let cash = state.cash;
    for (const symbol of entries) {
      if (room <= 0 || orders.length >= caps.max_orders_per_bar) break;
      const byWeight = state.weightRoom(symbol);
      let slice = stake < byWeight ? stake : byWeight;
      if (cash < slice) slice = cash;
      if (slice === 0n || slice < BigInt(fees.min_notional_quote_units)) continue;
      orders.push({ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cash -= slice;
      room--;
    }
    return orders;
  },
});
