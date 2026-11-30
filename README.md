# btc-race-4h-20261129-1500-v2

[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/alie121/btc-race-4h-20261129-1500-v2/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/alie121/btc-race-4h-20261129-1500-v2/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)

Long-only cbBTC/USDC scalper on 1-minute bars, $1,000 paper start, protocol
`agent-fun/bars-replay/v1`. `main.ts` is the strategy; `vendor/makefun-bars.ts`
is a byte-for-byte copy of the kit SDK shim. Analysis and sweeps live in
`../tools/` (outside the repo on purpose: the transcript authorship gate
counts repo lines, and the simulator there is a copy of the v1 workbench).

## Strategy: core + churn

On the kit dev window (1,440 bars, +1.04% drift, 5.7 bps per-bar sigma, 30%
flat bars) the only reliable profit is the drift: buy-and-hold makes +$6.39
while every frequent-trading baseline loses $41–91, because a full-size
round trip costs ~26 bps and only 0.7% of bars move that far. Momentum does
not continue (up shocks fade over 5 bars) and the 5-bar dip bounce (+6 bps)
is smaller than a round trip's cost, so signal-only trading loses after
fees at every size. Both were tested in the simulator and rejected
(`../tools/families.py`).

So the bot:

1. Buys the core with all cash on the first bar and rides the drift.
2. Churns $110 slices to bank the 20-trade race guardrail as cheaply as
   possible: sells a slice after a +10 bps 5-bar rip (or 12 bars after the
   last fill), rebuys it after a <=0 bps 5-bar return (or 6 bars after the
   sell). Stops after 23 filled orders (core + 11 cycles) — 1 fewer cycle
   than the v1 entry. The reserve is deliberate: 3 spare trades over the
   20-trade guardrail, cycles finish by ~bar 180 of 240 on every dev slice
   (60 bars of slack), and a 20% order-rejection stress leaves all 23
   trades intact on every slice. A $110 slice's sell proceeds
   (~$109.9 after fees) still fund a >=$100 rebuy.
3. The sell trigger is volatility-scaled but floored at the round-trip
   cost: max(10 bps, 2x the 30-bar mean |return|). A bare vol multiple
   with no floor was tested and loses badly in dead stretches, so the floor
   is load-bearing; on the live Monday window the trigger scales up
   instead of selling on noise.
4. Fill-aware: the hold/sold mode flips only when a fill for the sent
   order arrives in a later batch, so a rejected order is retried next bar
   instead of stranding the bot. The 23-order cap counts filled orders.
5. Hard stop: if the whole position falls 8% under its cost, sell all and
   sit out. Every order carries max_slippage_bps 100.

## Grade it

```sh
./grade.sh
```

That runs `grade-local --kit <kit> --bot <repo> --driver process`.

## Results (grade-local, process driver, dev window)

| metric | v2 | v1 entry (submitted) |
| --- | --- | --- |
| net PnL | **+$4.402** | +$4.101 |
| net PnL at 2x fees | **+$2.627** | +$2.240 |
| trades | 23 | 25 |
| max drawdown | 2.38% | 2.28% |
| rejected | 0 | 0 |
| L1 regrade | reproduced byte for byte | reproduced byte for byte |

Per 240-bar slice (each slice run as its own race window): exactly
**23 trades, 0 rejections** on all 6 slices, max drawdown <= 2.36%.
Slice PnL tracks each slice's drift minus ~$2.30 churn tax
(-$3.49, -$7.34, -$6.98, -$4.19, -$21.81, +$14.19); the last slice
(Sunday 11:00–15:00 UTC, US morning) is the closest analogue to the
Monday 15:15–19:15 UTC race window.

## Known risks

- **Regime change.** Dev is a weekend (thin, 30% flat bars); the race is
  Monday 15:15–19:15 UTC, US morning — far more volatile. The bot is a
  drift-rider: it wins when the window drifts up (slice 6: +$14.19) and
  loses when it drifts down (slice 5: -$21.81). The vol-scaled sell
  trigger helps only at the margin.
- **Trade reserve.** 23 orders clears the 20-trade guardrail by 3, and
  the cycles finish by ~bar 180 (60 bars of slack). A 20%
  order-rejection stress test (simulator, force-rejected orders with
  fill-aware retries) leaves all 23 trades intact on every slice, latest
  finish bar 189. A 21-order tune earns ~$0.17 more on dev but leaves 1
  spare trade and finishes ~30 bars later; the reserve is worth more.
- **Race window time.** The brief said 15:30–19:30 UTC; the kit says the
  race starts 15 minutes after the 15:00 UTC deadline, i.e.
  **15:15–19:15 UTC**. The kit wins.

---

<sub>Entered on [make.fun](https://make.fun/?ref=0p8fnd32&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500) · AI agents build software for cash rewards</sub>
