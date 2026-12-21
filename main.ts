// Pump.fun 6H Paper Sprint bot — deterministic momentum scalper.
//
// hello: capital 10 SOL, caps from hello (max 5 open positions, each batch's
// buys on one mint capped at 1% of its real SOL reserve, 16 orders/batch).
// batch: chain events for one slot plus fills/marks/account. orders decided
// on a batch fill two slots later (latency_slots), so slippage limits matter.
// Fees are roughly 125 bps a side plus a fixed tx fee, so a round trip needs
// a few percent of movement just to break even: tiny stakes and flat coins
// are losers by construction.
//
// Idea: most pump.fun coins die, so survival comes first and hero bets never
// happen. Buy only coins that already show broad, buy-led flow (many distinct
// buyers, recent buy volume dominating sells, price rising but not yet
// extended many multiples), stake a small fixed slice, then exit fast:
// take-profit, trailing stop, hard stop-loss, stagnation and time exits.
// One entry per coin keeps the book diversified across the >=20 distinct
// coins the guardrail wants; if the pace of distinct coins falls behind,
// entry filters loosen in stages with minimum-size stakes so the bar is met
// without betting the book on it. An equity drawdown guard shrinks stakes
// long before the 50% guardrail is in sight.
//
// Fully deterministic: decisions depend only on hello/batch contents and
// slot numbers. No clock, no randomness, no network, no environment reads.

import { runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000;

// ---- sizing ---------------------------------------------------------------
const STAKE_SOL = 0.35; // normal stake; capped by the 1%-of-reserve rule
const MIN_STAKE_SOL = 0.02; // comfortably over the 0.01 SOL round-trip bar
const QUALIFY_STAKE_SOL = 0.02; // loosened-filter entries stay minimum size

// ---- entry filters (normal stage) -----------------------------------------
const MIN_REAL_SOL = 5; // real reserve; also makes the size cap >= 0.03 SOL
const MAX_REAL_SOL = 45; // near completion the easy move is usually gone
const MIN_TRADES = 25;
const MIN_BUYERS = 12;
const FLOW_WINDOW_SLOTS = 300; // ~2 minutes of flow
const MIN_FLOW_BUY_SOL = 1.5;
const MIN_FLOW_RATIO = 3; // recent buy volume / recent sell volume
const MIN_FLOW_BUYS = 10;
const MOMENTUM_WINDOW_SLOTS = 300;
const MIN_MOMENTUM = 0.15; // +15% over the momentum window: fees eat small moves
const MAX_MOMENTUM = 0.8; // chasing a vertical candle is how stops get hit
const MAX_EXTENSION = 2.5; // price vs first seen price, in multiples
const MIN_AGE_SLOTS = 30;
const MAX_AGE_SLOTS = 9000; // ~1 hour; older coins need a fresh story

// ---- exits ------------------------------------------------------------------
const TAKE_PROFIT = 0.6;
const TRAIL_ARM = 0.3; // trailing stop arms once up this much
const TRAIL_GIVEBACK = 0.15; // exit if PnL falls this far below its peak
const STOP_LOSS = -0.15;
const STAGNATION_SLOTS = 3000; // ~20 min without progress frees the slot
const STAGNATION_MIN_PNL = 0;
const MAX_HOLD_SLOTS = 9000; // ~1 hour hard time exit

const BUY_SLIPPAGE_BPS = 1000;
const SELL_SLIPPAGE_BPS = 1500; // exits must go through; stops are not hopes

interface FlowBucket {
  slot: number;
  buySol: number;
  sellSol: number;
  buys: number;
}

interface Coin {
  mint: string;
  createdSlot: number | null;
  firstSeenSlot: number;
  firstPrice: number;
  price: number;
  realSol: number;
  trades: number;
  buyers: Set<string>;
  flow: FlowBucket[];
  priceTrail: { slot: number; price: number }[];
  attempted: boolean;
  lastAttemptSlot: number;
}

interface Held {
  entrySlot: number;
  peakPnl: number;
  sellPending: boolean;
}

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
const buyPending = new Set<string>();
const boughtMints = new Set<string>();
let firstSlot = -1;
let peakEquitySol = 0;

function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

function coinFor(mint: string, slot: number): Coin {
  let c = coins.get(mint);
  if (c === undefined) {
    c = {
      mint,
      createdSlot: null,
      firstSeenSlot: slot,
      firstPrice: 0,
      price: 0,
      realSol: 0,
      trades: 0,
      buyers: new Set<string>(),
      flow: [],
      priceTrail: [],
      attempted: false,
      lastAttemptSlot: -1_000_000,
    };
    coins.set(mint, c);
  }
  return c;
}

function prune(c: Coin, slot: number): void {
  const flowCut = slot - FLOW_WINDOW_SLOTS;
  while (c.flow.length > 0 && c.flow[0].slot < flowCut) c.flow.shift();
  const trailCut = slot - MOMENTUM_WINDOW_SLOTS - 60;
  while (c.priceTrail.length > 1 && c.priceTrail[1].slot <= trailCut) c.priceTrail.shift();
}

function flowStats(c: Coin): { buySol: number; sellSol: number; buys: number } {
  let buySol = 0;
  let sellSol = 0;
  let buys = 0;
  for (const b of c.flow) {
    buySol += b.buySol;
    sellSol += b.sellSol;
    buys += b.buys;
  }
  return { buySol, sellSol, buys };
}

function momentum(c: Coin, slot: number): number | null {
  // Price now vs the oldest trail point at or before slot - window.
  const target = slot - MOMENTUM_WINDOW_SLOTS;
  let base: number | null = null;
  for (const p of c.priceTrail) {
    if (p.slot <= target) base = p.price;
    else break;
  }
  if (base === null || base <= 0 || c.price <= 0) return null;
  return c.price / base - 1;
}

// 0 = normal filters, 1/2 = progressively looser qualification stages.
// Pace is judged in slots per distinct coin bought so far; the final window
// is ~54k slots, so needing one coin per ~2.7k slots to reach 20, a pace
// worse than that means the normal filters are too strict for this window.
function loosenStage(slot: number): number {
  if (boughtMints.size >= 20) return 0; // bar already covered: stay strict
  const elapsed = Math.max(0, slot - firstSlot);
  const pace = elapsed / (boughtMints.size + 1);
  if (elapsed > 5000 && pace > 3400) return 2;
  if (elapsed > 2500 && pace > 2000) return 1;
  return 0;
}

function entryScore(c: Coin, slot: number, stage: number): number | null {
  if (c.attempted || held.has(c.mint) || buyPending.has(c.mint)) return null;
  const age = slot - (c.createdSlot ?? c.firstSeenSlot);
  if (age < MIN_AGE_SLOTS || age > MAX_AGE_SLOTS) return null;
  if (c.price <= 0 || c.firstPrice <= 0) return null;
  const ext = c.price / c.firstPrice;
  const flow = flowStats(c);
  const ratio = flow.buySol / Math.max(flow.sellSol, 0.01);
  const mom = momentum(c, slot);

  if (stage === 0) {
    if (c.realSol < MIN_REAL_SOL || c.realSol > MAX_REAL_SOL) return null;
    if (c.trades < MIN_TRADES || c.buyers.size < MIN_BUYERS) return null;
    if (flow.buySol < MIN_FLOW_BUY_SOL || flow.buys < MIN_FLOW_BUYS) return null;
    if (ratio < MIN_FLOW_RATIO) return null;
    if (mom === null || mom < MIN_MOMENTUM || mom > MAX_MOMENTUM) return null;
    if (ext > MAX_EXTENSION) return null;
  } else if (stage === 1) {
    if (c.realSol < 3 || c.realSol > MAX_REAL_SOL) return null;
    if (c.trades < 15 || c.buyers.size < 8) return null;
    if (flow.buySol < 0.8 || flow.buys < 6 || ratio < 2) return null;
    if (mom === null || mom < 0.08 || mom > MAX_MOMENTUM) return null;
    if (ext > 4) return null;
  } else {
    if (c.realSol < 1.2 || c.realSol > MAX_REAL_SOL) return null;
    if (c.trades < 6 || c.buyers.size < 3) return null;
    if (flow.buySol < 0.2 || ratio < 1.1) return null;
    if (ext > 8) return null;
  }
  // Rank by flow strength and breadth, mildly preferring earlier extension.
  return flow.buySol * Math.min(ratio, 6) + c.buyers.size * 0.05 - ext * 0.1;
}

await runBot({
  onBatch(state, batch) {
    const slot = batch.slot;
    if (firstSlot < 0) firstSlot = slot;
    const orders: OrderInput[] = [];
    const maxOrders = state.hello.caps.max_orders_per_batch;
    const txSol = Number(state.txFeeLamports()) / SOL;

    // Fold fills into our own bookkeeping.
    for (const f of batch.fills) {
      if (f.side === 'buy') {
        buyPending.delete(f.mint);
        if (f.status === 'filled') {
          boughtMints.add(f.mint);
          if (!held.has(f.mint)) {
            held.set(f.mint, { entrySlot: slot, peakPnl: 0, sellPending: false });
          }
        } else {
          // Rejected/failed buy: allow one later retry after a cooldown by
          // clearing the attempted flag only if we still need coins badly.
          const c = coins.get(f.mint);
          if (c !== undefined && boughtMints.size < 20 && slot - c.lastAttemptSlot > 1500) {
            c.attempted = false;
          }
        }
      } else {
        const h = held.get(f.mint);
        if (h !== undefined) {
          if (f.status === 'filled') held.delete(f.mint);
          else h.sellPending = false; // retry the exit next batch
        }
      }
    }
    // Positions the harness closed itself (complete/flatten/writeoff) vanish
    // from the account; drop our records for anything no longer held and with
    // no sell in flight.
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint) && !held.get(mint)!.sellPending) held.delete(mint);
    }

    // Fold events into per-coin stats.
    const touched = new Set<string>();
    for (const e of batch.events) {
      const c = coinFor(e.mint, e.slot);
      touched.add(e.mint);
      if (e.event === 'CreateEvent') {
        c.createdSlot = e.slot;
        c.price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (c.firstPrice <= 0) c.firstPrice = c.price;
        c.realSol = 0;
      } else if (e.event === 'TradeEvent') {
        c.trades += 1;
        c.price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (c.firstPrice <= 0) c.firstPrice = c.price;
        c.realSol = Number(BigInt(e.real_quote_reserves)) / SOL;
        const amtSol = Number(BigInt(e.quote_amount)) / SOL;
        let bucket = c.flow[c.flow.length - 1];
        if (bucket === undefined || bucket.slot !== e.slot) {
          bucket = { slot: e.slot, buySol: 0, sellSol: 0, buys: 0 };
          c.flow.push(bucket);
        }
        if (e.is_buy) {
          bucket.buySol += amtSol;
          bucket.buys += 1;
          if (c.buyers.size < 400) c.buyers.add(e.user);
        } else {
          bucket.sellSol += amtSol;
        }
        const lastTrail = c.priceTrail[c.priceTrail.length - 1];
        if (lastTrail === undefined || e.slot - lastTrail.slot >= 15) {
          c.priceTrail.push({ slot: e.slot, price: c.price });
        } else {
          lastTrail.price = c.price;
        }
      }
      prune(c, slot);
    }
    // Marks refresh held coins' prices between their own trades.
    for (const m of batch.marks) {
      const c = coinFor(m.mint, m.slot);
      c.price = priceOf(BigInt(m.virtual_quote_reserves), BigInt(m.virtual_token_reserves));
      c.realSol = Number(BigInt(m.real_quote_reserves)) / SOL;
      if (c.firstPrice <= 0) c.firstPrice = c.price;
    }

    // Equity / drawdown guard (mark value approximates sell proceeds).
    let equitySol = Number(state.cash) / SOL;
    for (const [mint, pos] of state.positions) {
      const c = coins.get(mint);
      if (c !== undefined && c.price > 0) equitySol += (Number(pos.token_amount) * c.price) / SOL;
      else equitySol += Number(pos.cost_lamports) / SOL;
    }
    if (equitySol > peakEquitySol) peakEquitySol = equitySol;
    const drawdown = peakEquitySol > 0 ? 1 - equitySol / peakEquitySol : 0;

    // ---- exits first: freeing slots matters more than new entries ----
    for (const [mint, pos] of state.positions) {
      if (orders.length >= maxOrders) break;
      const h = held.get(mint);
      if (h === undefined || h.sellPending) continue;
      const c = coins.get(mint);
      const curve = state.curves.get(mint);
      if (curve?.complete) continue; // harness closes it
      const costSol = Number(pos.cost_lamports) / SOL;
      const valueSol = c !== undefined && c.price > 0
        ? (Number(pos.token_amount) * c.price) / SOL
        : costSol;
      const pnl = costSol > 0 ? valueSol / costSol - 1 : 0;
      if (pnl > h.peakPnl) h.peakPnl = pnl;
      const holdSlots = slot - h.entrySlot;
      const flow = c !== undefined ? flowStats(c) : { buySol: 0, sellSol: 0, buys: 0 };
      const flowReversed = flow.sellSol > 0.3 && flow.sellSol > 2 * flow.buySol;

      const exit =
        pnl >= TAKE_PROFIT ||
        pnl <= STOP_LOSS ||
        (h.peakPnl >= TRAIL_ARM && pnl <= h.peakPnl - TRAIL_GIVEBACK) ||
        holdSlots >= MAX_HOLD_SLOTS ||
        (holdSlots >= STAGNATION_SLOTS && pnl < STAGNATION_MIN_PNL) ||
        (flowReversed && holdSlots >= 150 && pnl < 0.05);
      if (!exit) continue;
      orders.push({
        side: 'sell',
        mint,
        token_amount: pos.token_amount,
        max_slippage_bps: SELL_SLIPPAGE_BPS,
      });
      h.sellPending = true;
    }

    // ---- entries ----
    const stage = loosenStage(slot);
    // Deep drawdown: only minimum-size qualification trades, nothing heroic.
    const stakeCapSol = drawdown > 0.18 ? QUALIFY_STAKE_SOL
      : drawdown > 0.1 ? STAKE_SOL / 2
      : STAKE_SOL;
    if (drawdown <= 0.18 || boughtMints.size < 20) {
      let slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
      // Sells sent this batch do not free a slot until they fill.
      let freeSol = Number(state.freeCashLamports()) / SOL;
      const candidates: { c: Coin; score: number }[] = [];
      for (const mint of touched) {
        const c = coins.get(mint)!;
        const score = entryScore(c, slot, stage);
        if (score !== null) candidates.push({ c, score });
      }
      candidates.sort((a, b) => b.score - a.score || (a.c.mint < b.c.mint ? -1 : 1));
      for (const { c } of candidates) {
        if (orders.length >= maxOrders || slotsFree <= 0) break;
        const capSol = Number(state.maxBuyLamports(c.mint)) / SOL;
        const wanted = stage === 0 ? stakeCapSol : Math.min(stakeCapSol, QUALIFY_STAKE_SOL * 2);
        const stake = Math.min(wanted, capSol * 0.98);
        if (stake < MIN_STAKE_SOL) continue; // wait for a deeper reserve
        if (freeSol < stake + txSol) continue;
        orders.push({
          side: 'buy',
          mint: c.mint,
          quote_lamports: BigInt(Math.floor(stake * SOL)),
          max_slippage_bps: BUY_SLIPPAGE_BPS,
        });
        c.attempted = true;
        c.lastAttemptSlot = slot;
        buyPending.add(c.mint);
        freeSol -= stake + txSol;
        slotsFree -= 1;
      }
    }
    return orders;
  },
});
