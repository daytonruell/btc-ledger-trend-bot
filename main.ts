// BTC Ledger bot: patient trend-following with a wide trailing stop.
//
// Strategy (see STRATEGY.md for the full write-up):
//   * It keeps an exact integer ledger of its own BTC balance, positions and
//     pending orders, mirroring the replay rules, so every decision is made
//     against the same total-holdings figure the engine uses.
//   * Per asset it watches the log close through two EMAs: fast (8 candles,
//     2h) and slow (24 candles, 6h). It buys 50% of total holdings when the
//     trend is confirmed on three fronts at once: the fast EMA is above the
//     slow EMA, the 8-candle momentum is positive, and the slow EMA itself is
//     rising (its 8-candle slope clears 0.1%). At most two assets can be held
//     at once, so total exposure stays near 100% only while two trends agree.
//   * Once in, it is patient: it exits only when the price falls 5% under its
//     peak since entry (trailing stop), when the global drawdown guard fires,
//     or in the endgame. It does not exit on EMA crosses or momentum dips:
//     15-minute noise is ~0.3-0.45% per candle, so a 5% stop only fires on a
//     real trend break, and early exits were measured to cost more in fees and
//     whipsaw than they save.
//   * A global guard sells everything if total holdings fall 3% under their
//     peak, and blocks new buys for 24 steps afterwards.
//   * No new positions are opened in the last 20 steps of the 288-step window
//     (an order there would barely fill), and positions are closed from step
//     280 on, so the bot ends the window in BTC.
//   * Backtested on the kit's practice window (2026-12-01 to 2026-12-04,
//     alts up ~7-10% vs BTC): score 1.0575 BTC, final 1.0840 BTC, worst
//     drawdown 2.45%, 4 trades. On mirrored (down ~9%), time-reversed and
//     volatility-damped copies of the same window it scores 0.9441, 0.9410
//     and 1.0053: it gives back little when the trend is against it and
//     stays near flat when there is no trend.
//   * Deterministic: no clock, no randomness, no network, no floats in the
//     ledger (BigInt only). Signals use floats on log prices, which are a pure
//     function of the input lines, so two runs answer identically.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON candle per stdin line, one JSON
// decision per line on stdout, in lockstep, then stdin ends and the program
// exits. A line it cannot parse is answered with a hold.

const STEP_MS = 15 * 60_000;
const START_PBTC = 1000000000000n;
const FEE_KEEP = 9970n; // a fill keeps 9970/10000 of the value: 0.3% fee
const SCALE = 1000000000000n;

// Signal parameters (candles of 15 minutes).
const FAST_SPAN = 8; // 2h
const SLOW_SPAN = 24; // 6h
const MOM_SPAN = 8; // 8-candle momentum
const SLOPE_SPAN = 8; // slow-EMA slope lookback
const WARMUP = 24; // candles before the first trade on an asset
const BUY_PCT = 50;
const ENTER_GAP = 0.0005; // fast EMA must clear slow EMA by 0.05% (log)
const ENTER_MOM = 0.001; // 8-candle momentum must clear 0.1% (log)
const ENTER_SLOPE = 0.001; // slow EMA must rise 0.1% over 8 candles (log)
const TRAIL_PCT = 0.05; // 5% trailing stop under the peak since entry
const GUARD_DROP_NUM = 97n; // equity 3% under its peak: exit everything
const GUARD_COOLDOWN = 24; // steps with no new buys after a guard exit
const LAST_BUY_STEP = 268; // no new positions in the last 20 steps
const EXIT_ALL_STEP = 280; // from here, close every position

const HOLD = '{"action":"hold"}\n';

interface Pending {
  side: 'buy' | 'sell';
  t: number;
  amount: bigint; // buy: pBTC reserved; sell: qty in 1e-12 units
}

interface AssetState {
  closes: number[]; // log closes, for the signal EMAs
  slowHist: number[]; // slow EMA after each candle, for its slope
  emaFast: number;
  emaSlow: number;
  qty: bigint; // 1e-12 units held
  pending: Pending | null;
  latestClose: bigint; // pBTC per whole unit
  peakSinceEntry: number; // log of the highest close since entry
  holding: boolean;
}

const assets = new Map<string, AssetState>();
let btc = START_PBTC;
let step = -1; // index of the current 15-minute step (0-based)
let lastT = -1;
let equityPeak = START_PBTC;
let guardUntilStep = -1;

function assetState(name: string): AssetState {
  let s = assets.get(name);
  if (s === undefined) {
    s = {
      closes: [],
      slowHist: [],
      emaFast: 0,
      emaSlow: 0,
      qty: 0n,
      pending: null,
      latestClose: 0n,
      peakSinceEntry: -Infinity,
      holding: false,
    };
    assets.set(name, s);
  }
  return s;
}

/** Total holdings E: BTC balance plus positions at their latest closes. */
function totalHoldings(): bigint {
  let e = btc;
  for (const s of assets.values()) {
    if (s.qty > 0n && s.latestClose > 0n) e += (s.qty * s.latestClose) / SCALE;
  }
  return e;
}

/** Value currently held in assets, as a share of total holdings. */
function exposure(): number {
  const e = totalHoldings();
  if (e === 0n) return 1;
  let held = 0n;
  for (const s of assets.values()) {
    if (s.qty > 0n && s.latestClose > 0n) held += (s.qty * s.latestClose) / SCALE;
  }
  return Number(held) / Number(e);
}

/** pBTC already reserved by buys still waiting to fill. */
function reservedBuys(): bigint {
  let sum = 0n;
  for (const s of assets.values()) {
    if (s.pending !== null && s.pending.side === 'buy') sum += s.pending.amount;
  }
  return sum;
}

/**
 * Settle the pending order on this asset, if its fill step has arrived. A fill
 * happens at this candle's open when this line closes exactly one step after
 * the order was decided; a later line means the order was rejected (no candle
 * at the next step) and nothing changed.
 */
function settle(s: AssetState, t: number, open: bigint): void {
  const p = s.pending;
  if (p === null) return;
  s.pending = null;
  if (t !== p.t + STEP_MS) return; // rejected: no fill, nothing changes
  if (p.side === 'buy') {
    const q = ((p.amount * FEE_KEEP) / 10000n) * SCALE / open;
    if (q <= 0n) return; // rejected at the fill: takes no BTC
    btc -= p.amount;
    s.qty += q;
    s.holding = true;
    s.peakSinceEntry = -Infinity; // set from the next close
  } else {
    const proceeds = ((p.amount * open) / SCALE) * FEE_KEEP / 10000n;
    btc += proceeds;
    s.qty -= p.amount;
    if (s.qty <= 0n) {
      s.qty = 0n;
      s.holding = false;
      s.peakSinceEntry = -Infinity;
    }
  }
}

function decide(line: string): string {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const tNum = t as number;
  const openB = BigInt(open);
  const closeB = BigInt(close);
  if (openB <= 0n || closeB <= 0n) return HOLD;

  if (lastT !== tNum) {
    step += 1;
    lastT = tNum;
  }
  const s = assetState(asset as string);
  s.latestClose = closeB;
  settle(s, tNum, openB);

  // Track the signal on log closes.
  const lp = Math.log(Number(closeB));
  s.closes.push(lp);
  if (s.closes.length === 1) {
    s.emaFast = lp;
    s.emaSlow = lp;
  } else {
    const aF = 2 / (FAST_SPAN + 1);
    const aS = 2 / (SLOW_SPAN + 1);
    s.emaFast += aF * (lp - s.emaFast);
    s.emaSlow += aS * (lp - s.emaSlow);
  }
  s.slowHist.push(s.emaSlow);
  if (s.holding && lp > s.peakSinceEntry) s.peakSinceEntry = lp;

  // Global drawdown guard, checked on total holdings at this line.
  const e = totalHoldings();
  if (e > equityPeak) equityPeak = e;
  const guardHit = e < (equityPeak * GUARD_DROP_NUM) / 100n;
  if (guardHit && step > guardUntilStep) guardUntilStep = step + GUARD_COOLDOWN;

  const gap = s.emaFast - s.emaSlow;
  const mom =
    s.closes.length > MOM_SPAN
      ? lp - s.closes[s.closes.length - 1 - MOM_SPAN]
      : 0;
  const slope =
    s.slowHist.length > SLOPE_SPAN
      ? s.emaSlow - s.slowHist[s.slowHist.length - 1 - SLOPE_SPAN]
      : 0;

  // Exit first: a held position leaves on the trailing stop, the guard, or
  // the endgame. A sell of 100% always closes the whole position.
  if (s.holding) {
    const trailHit =
      s.peakSinceEntry !== -Infinity &&
      lp < s.peakSinceEntry - Math.log(1 + TRAIL_PCT);
    if (guardHit || step >= EXIT_ALL_STEP || trailHit) {
      s.pending = { side: 'sell', t: tNum, amount: s.qty };
      return '{"action":"sell","pct":100}\n';
    }
    return HOLD;
  }

  // No position: only buy on a confirmed uptrend, inside the window, with
  // room under full exposure and outside a guard cooldown.
  if (s.pending !== null) return HOLD; // a buy is still waiting to fill
  if (s.closes.length < WARMUP) return HOLD;
  if (step > LAST_BUY_STEP || step <= guardUntilStep) return HOLD;
  if (exposure() >= 1) return HOLD;
  if (gap > ENTER_GAP && mom > ENTER_MOM && slope > ENTER_SLOPE) {
    // Reserve the spend now; the fill (and the BTC leaving) happens next step.
    const spend = (e * BigInt(BUY_PCT)) / 100n;
    if (spend > btc - reservedBuys()) return HOLD;
    s.pending = { side: 'buy', t: tNum, amount: spend };
    return `{"action":"buy","pct":${BUY_PCT}}\n`;
  }
  return HOLD;
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  const out = decide(line);
  if (!process.stdout.write(out)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
