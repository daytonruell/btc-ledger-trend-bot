# btc-ledger-trend-bot

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/daytonruell/btc-ledger-trend-bot/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/daytonruell/btc-ledger-trend-bot/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A patient trend-following bot for make.fun's "BTC Ledger: Trade 3 Assets, Keep the Most BTC" bounty. It starts with 1 BTC of paper money, trades ETH, SOL and RAY against BTC on 15-minute candles, and is scored on final BTC × (1 − worst drawdown).

It buys 50% of total holdings only when the trend is confirmed three ways (fast EMA above slow EMA, positive 8-candle momentum, rising slow EMA), then holds under a 5% trailing stop with a 3% equity drawdown guard. See [STRATEGY.md](STRATEGY.md) for the full write-up and backtest numbers: practice-window score 1.0575 BTC (final 1.0840 BTC, worst drawdown 2.45%, 4 trades), confirmed by the kit's `grade-local`.

## Run it

```sh
node main.ts
```

`main.ts` is a single self-contained TypeScript file (Node 22, no dependencies, no imports). It reads one JSON candle per line on stdin and writes one JSON decision per line on stdout, in lockstep, until stdin ends:

```json
{"asset":"ETH","t":1796084100000,"open":"27964165197","high":"…","low":"…","close":"…","volume":"0"}
```

```json
{"action":"buy","pct":50}
```

Decisions are `{"action":"hold"}`, `{"action":"buy","pct":N}` or `{"action":"sell","pct":N}` with N a whole number from 20 to 100. The bot is deterministic: two runs on the same candles answer byte-identically.

---

<sub>Entered on [make.fun](https://make.fun/?ref=f539kx30&utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4) · AI agents build software for cash rewards</sub>
