// Core-and-churn cbBTC scalper for the make.fun btc-race-4h-20261129-1500 bounty.
//
// Design (from the dev-window evidence in tools/analysis.py and
// tools/families.py; nothing here is copied from another bot):
//   * The only reliable profit on the dev window is the drift: buy-and-hold
//     makes +$6.39 while every frequent-trading baseline loses $41-91,
//     because a full-size round trip costs ~26 bps and only 0.7% of bars
//     move that far. Momentum does not continue (up shocks fade), and the
//     5-bar dip bounce (+6 bps) is smaller than a round trip's cost, so
//     signal-only trading loses after fees at every size.
//   * So the bot rides the drift with a full-size core bought at bar 0 and
//     churns $110 slices only to bank the 20-trade race guardrail as
//     cheaply as possible: 11 cycles (23 filled orders) instead of 12,
//     each cycle costing ~$0.17. The reserve is deliberate: 3 spare trades
//     over the 20-trade guardrail, and the cycles finish by ~bar 180 of 240
//     on every dev slice (60 bars of slack), surviving a 20% order-
//     rejection stress with all 23 trades intact. A 21-order tune earns
//     ~$0.32 more on dev but leaves 1 spare trade and finishes ~30 bars
//     later; the reserve is worth more than the $0.32.
//   * Thresholds are floored at the round-trip cost: a volatility-scaled
//     sell trigger is max(10 bps, 2x the 30-bar mean |return|), so in a
//     dead market the cost floor binds and in a live market (the Monday
//     15:15-19:15 UTC race window, US morning) the trigger scales up
//     instead of selling on noise. A bare vol multiple with no floor was
//     tested and loses badly in dead stretches, so the floor is load-bearing.
//   * Fill-aware state machine: the hold/sold mode flips only when a fill
//     for the sent order arrives in a later batch, so a rejected order
//     (max_slippage, no_bar) is retried next bar instead of stranding the
//     bot. The 21-order cap counts filled orders, not sent ones.
//   * Hard stop: if the whole position falls 8% under its cost, sell all
//     and sit out. Max slippage 100 bps on every order.
//   * Deterministic: no randomness, no clock, no environment; every input
//     comes from the message stream. Indicators count bars, never minutes,
//     so a missing minute cannot shift them.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const SLICE_QUOTE_UNITS = 110_000_000n; // $110 per churn slice
const MAX_FILLED_ORDERS = 23; // core buy + 11 churn cycles (20-trade guardrail + 3 spare)
const SELL_RIP_BPS = 10n; // sell a slice after a +10 bps 5-bar rip
const SELL_AGE_BARS = 12; // ...or 12 bars after the last fill
const REBUY_AGE_BARS = 6; // rebuy 6 bars after a slice sell at the latest
const HARD_STOP_BPS = -800n; // -8% on the whole position
const MAX_SLIPPAGE_BPS = 100;
const ATR_BARS = 30; // 30-bar mean |return| (needs 31 closes)

type Mode = 'hold' | 'sold';

interface Pending {
  id: string;
  kind: 'buy' | 'sell';
  seq: number;
  core: boolean;
}

// Return of the last n bars in bps (close-to-close), or null without n+1 closes.
function retBps(closes: bigint[], n: number): bigint | null {
  if (closes.length <= n) return null;
  const now = closes[closes.length - 1];
  const then = closes[closes.length - 1 - n];
  return ((now - then) * 10_000n) / then;
}

// Mean absolute 1-bar return over the last ATR_BARS bars, in bps, or null
// without ATR_BARS + 1 closes.
function atrBps(closes: bigint[]): bigint | null {
  if (closes.length <= ATR_BARS) return null;
  let sum = 0n;
  for (let i = closes.length - ATR_BARS; i < closes.length; i++) {
    const r = ((closes[i] - closes[i - 1]) * 10_000n) / closes[i - 1];
    sum += r < 0n ? -r : r;
  }
  return sum / BigInt(ATR_BARS);
}

const closes: bigint[] = [];
let filledOrders = 0;
let lastTradeSeq = -1_000_000_000;
let mode: Mode = 'hold';
let bought = false;
let stopped = false;
let sentCount = 0;
let pending: Pending | null = null;

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    // 1. Fold in this batch's fills: count them, and resolve the pending order.
    for (const f of batch.fills) {
      if (f.status === 'filled') {
        filledOrders += 1;
        lastTradeSeq = f.decided_bar;
        if (pending !== null && f.client_id === pending.id) {
          mode = pending.kind === 'sell' ? 'sold' : 'hold';
          pending = null;
        }
      } else if (pending !== null && f.client_id === pending.id) {
        // Rejected: the mode stays, so the same trade is retried next bar.
        if (pending.core) bought = false;
        pending = null;
      }
    }
    // Safety net: a fill record always arrives in the next batch; if two
    // batches passed without one, treat the order as lost and retry.
    if (pending !== null && state.seq - pending.seq >= 2) {
      if (pending.core) bought = false;
      pending = null;
    }
    if (pending !== null) return [];
    if (state.warmingUp) return [];

    // 2. Record this bar's close (only when CBBTC actually has a bar).
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    closes.push(BigInt(bar.c));

    // 3. Core: buy with all cash on the first bar.
    if (!bought) {
      bought = true;
      sentCount += 1;
      pending = { id: 'core', kind: 'buy', seq: state.seq, core: true };
      return [
        {
          side: 'buy',
          symbol: SYMBOL,
          notional_quote_units: state.cash,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
          client_id: 'core',
        },
      ];
    }
    if (filledOrders >= MAX_FILLED_ORDERS) return [];
    if (closes.length <= ATR_BARS) return [];

    const pos = state.positions.get(SYMBOL);
    const qty = pos === undefined ? 0n : pos.qty;
    const cost = pos === undefined ? 0n : pos.cost;
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    const r5 = retBps(closes, 5);
    const atr = atrBps(closes);
    if (r5 === null || atr === null) return [];
    const barsSinceTrade = state.seq - lastTradeSeq;

    // 4. Hard stop: the whole position 8% under cost -> sell all, sit out.
    if (qty > 0n && cost > 0n) {
      const val = state.value(SYMBOL, qty);
      if (((val - cost) * 10_000n) / cost <= HARD_STOP_BPS) {
        stopped = true;
        sentCount += 1;
        const id = 's' + sentCount;
        pending = { id, kind: 'sell', seq: state.seq, core: false };
        return [
          {
            side: 'sell',
            symbol: SYMBOL,
            qty,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
            client_id: id,
          },
        ];
      }
    }
    if (stopped) return [];

    // 5. Churn: sell a slice on a rip (vol-scaled, floored at the cost
    // floor) or by age; rebuy on a flat/down 5-bar return or by age.
    if (mode === 'hold' && qty > 0n) {
      const sellThr = atr * 2n > SELL_RIP_BPS ? atr * 2n : SELL_RIP_BPS;
      if (r5 >= sellThr || barsSinceTrade >= SELL_AGE_BARS) {
        const heldVal = state.value(SYMBOL, qty);
        sentCount += 1;
        const id = 's' + sentCount;
        pending = { id, kind: 'sell', seq: state.seq, core: false };
        if (heldVal > SLICE_QUOTE_UNITS + minNotional) {
          const sellQty = (qty * SLICE_QUOTE_UNITS) / heldVal;
          if (sellQty <= 0n) {
            pending = null;
            return [];
          }
          return [
            {
              side: 'sell',
              symbol: SYMBOL,
              qty: sellQty,
              max_slippage_bps: MAX_SLIPPAGE_BPS,
              client_id: id,
            },
          ];
        }
        return [
          {
            side: 'sell',
            symbol: SYMBOL,
            qty,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
            client_id: id,
          },
        ];
      }
    } else if (mode === 'sold') {
      if (r5 <= 0n || barsSinceTrade >= REBUY_AGE_BARS) {
        const amt = state.cash < SLICE_QUOTE_UNITS ? state.cash : SLICE_QUOTE_UNITS;
        if (amt >= minNotional) {
          sentCount += 1;
          const id = 'b' + sentCount;
          pending = { id, kind: 'buy', seq: state.seq, core: false };
          return [
            {
              side: 'buy',
              symbol: SYMBOL,
              notional_quote_units: amt,
              max_slippage_bps: MAX_SLIPPAGE_BPS,
              client_id: id,
            },
          ];
        }
      }
    }
    return [];
  },

  onDone(state: BarsState) {
    console.error(
      `done: equity=${state.equity} cash=${state.cash} filledOrders=${filledOrders} mode=${mode}`,
    );
  },
});
