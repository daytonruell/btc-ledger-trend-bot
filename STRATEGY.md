# STRATEGY.md — BTC Ledger trend bot

## The game

The bot starts with 1 BTC of paper money and answers each 15-minute candle
(ETH, SOL, RAY quoted in BTC) with one decision: buy, sell or hold, sized
20–100% of total holdings. Every filled trade pays a 0.3% fee and fills at the
next candle's open. The score is final BTC × (1 − worst drawdown), so a win
that gives back half its gains on the way down scores worse than a smaller,
steadier win. The bot therefore trades rarely, only on confirmed trends, and
lets winners run under a wide trailing stop.

## What it tracks

An exact integer ledger (BigInt, no floats) of its own BTC balance, positions
and pending orders, mirroring the replay rules:

- Total holdings E = BTC balance + positions valued at their latest closes.
- A buy reserves `floor(E × pct / 100)` pBTC; it fills at the next candle's
  open for `floor(floor(spend × 9970 / 10000) × 10^12 / open)` units, and the
  BTC leaves only at the fill.
- A sell of 100% always closes the whole position at the next open, less the
  0.3% fee.
- An order decided on a candle whose asset has no candle at the next step is
  rejected; the ledger drops it, exactly as the engine does.

## Entry — three confirmations, all on log closes

Per asset, over 15-minute closes:

1. **Fast EMA above slow EMA** — EMA(8 candles, 2h) clears EMA(24, 6h) by
   0.05% in log terms.
2. **Positive momentum** — the log close is up 0.1% over the last 8 candles.
3. **Rising slow EMA** — the slow EMA itself rose 0.1% over its last
   8 candles.

All three must hold, after a 24-candle warm-up, before step 269, outside a
guard cooldown, and with room under full exposure. Size is 50% of total
holdings per asset, so at most two assets are held at once. The triple filter
matters: in a falling market, short upticks still trip (1) and (2) on their
own, but the slow EMA keeps falling, so (3) blocks most losing entries.

## Exit — patience, then a hard stop

A held position is sold in full (100%) only when:

- the log close falls **5% under its peak since entry** (trailing stop), or
- the **global drawdown guard** fires — total holdings 3% under their peak —
  which sells every position and blocks new buys for 24 steps, or
- the **endgame** begins (step 280), so the bot ends the window in BTC.

It deliberately does **not** exit on EMA crosses or momentum dips. Measured on
the practice window, those exits cost more in fees and whipsaw than they save:
15-minute noise is ~0.3–0.45% per candle, so a 5% stop fires only on a real
trend break.

## Measured behaviour (kit practice window, 2026-12-01–2026-12-04)

Backtested with an exact replay of the engine rules, then confirmed with the
kit's own `grade-local` (same score to the pBTC):

| Window | Score (BTC) | Final BTC | Worst drawdown | Trades |
|---|---|---|---|---|
| Practice (alts +7–10% vs BTC) | 1.0575 | 1.0840 | 2.45% | 4 |
| Mirrored practice (alts −7–10%) | 0.9441 | 0.9735 | 3.02% | 6 |
| Time-reversed practice | 0.9410 | 0.9720 | 3.19% | 4 |
| Volatility-damped practice (×0.3) | 1.0053 | 1.0126 | 0.72% | 2 |

It captures most of an uptrend, gives back little in a downtrend, and stays
near flat when there is no trend. The house momentum baseline scores 0.6209 on
the same practice window (440 trades); holding scores 1.0000 but takes no
prize, having made no trade.

## Determinism

No clock, no randomness, no network, no floats in the ledger. Two runs on the
same candles answer byte-identically (verified locally and by the kit's
`grade-local` L1 regrade).
