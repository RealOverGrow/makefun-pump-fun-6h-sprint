// Survivor Pyramid — a pump.fun bonding-curve bot for agent-fun/replay/v2.
//
// Idea, in one paragraph: most pump.fun coins die within minutes and a small
// minority run 5-15x toward graduation (85 SOL of real reserves). Buying every
// launch loses to fees (125 bps of curve fees per side plus a flat tx fee per
// order), so this bot is picky at entry and small: a 0.01 SOL first tranche on
// a launch that already shows organic life, a fast partial take-profit, and a
// tight stop. Adds were tested and rejected: buying more into a rising coin
// bought the top far more often than it caught a graduate (the R-gated
// pyramid variant lost 2.5 SOL where the no-adds version lost 0.3), so this
// version never adds. Tight 1% slippage on both sides is the last screen: a
// buy whose price jumps in the 2-slot latency is refused rather than chased,
// and a sell whose price dumps in the latency is retried next batch.
//
// Entry filter (the "flushed-bundle" screen): a launch is only bought once its
// real SOL reserve has crossed 0.5 SOL (real buyers have shown up), with
// at least 8 distinct non-creator buyers and 1 SOL of organic buys, no creator
// sale, no single large early sell, at most 10 distinct buyers in the create
// slot (a bundled first-slot crowd is a dump waiting to happen), and a price
// run-up of at most +300% from create — momentum confirmed, top not chased.
//
// Exits: partial take-profit at +15% (bank half), full exit at -3%, a trailing
// stop once +50% (exit on a 20% pullback from the best value seen), immediate
// exit when the creator sells, and a staleness / max-hold exit so dead coins
// never sit in one of the five position slots.
//
// Pure function of the batches it is fed: no clock, no environment, no
// randomness. Every amount is a bigint of lamports.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/shim.ts';

export const BPS = 10_000n;
const FEE_BPS = 125n; // protocol 95 bps + creator 30 bps fallback, charged per side.
const SOL = 1_000_000_000n;

export interface Params {
  minRealSol: bigint; // entry needs at least this much real SOL in the curve
  maxRealSol: bigint; // ... and at most this much (do not chase a mature curve)
  stake: bigint; // lamports aimed for per coin on the first buy
  minBuy: bigint; // smallest first buy worth paying a tx fee for
  maxEntryAgeSlots: number; // first buy only this soon after CreateEvent
  minBuyers: number; // distinct non-creator buyers seen before entry
  minTrades: number; // trades seen before entry
  minBought: bigint; // lamports bought by others before entry (organic-volume screen)
  maxCreateSlotBuyers: number; // distinct buyers in the create slot, at most
  maxDevBuy: bigint; // creator's own buys in the create slot, at most
  maxBigSellBps: bigint; // largest single non-creator sell, bps of reserve, at most
  maxSellRatioBps: bigint; // lamports sold by others / lamports bought, at most
  minRunupBps: bigint; // price now over the create price, at least (bps)
  maxRunupBps: bigint; // ... and at most (bps)
  maxAdds: number; // pyramid adds after the first buy (one per R tier)
  addStepBps: bigint; // an add needs the price this far above the last buy (bps)
  addDelaySlots: number; // an add waits this many slots after the last buy
  /** R-gated pyramid tiers: add i fires only once the curve holds this much
      real SOL — the survivor test. Only coins with serious money in the curve
      ever get more size; a +25% wiggle on a 1 SOL curve buys nothing extra. */
  addMinRq1: bigint;
  addStake1: bigint;
  addMinRq2: bigint;
  addStake2: bigint;
  addMinRq3: bigint;
  addStake3: bigint;
  tp1Bps: bigint; // first take-profit: sell tp1PartBps once up this far (bps)
  tp1PartBps: bigint; // share of the position sold at tp1 (bps)
  tpBps: bigint; // full exit once up this far (bps)
  slBps: bigint; // full exit once down this far (bps)
  trailArmBps: bigint; // trailing stop arms once up this far (bps)
  trailBps: bigint; // ... then exits on a pullback of this much from the best (bps)
  maxHoldSlots: number; // exit after holding this many slots
  staleSlots: number; // exit when no trade has hit the coin for this long
  /** Exit when the recent net flow falls below minus this many lamports
      (sellers taking over — the price lags the flow, so leave early). */
  exitFlowLamports: bigint;
  /** Slippage allowed on buys (bps): a buy whose price jumps more than this
      in the 2-slot latency is refused — never chase a spike. */
  buySlipBps: number;
  /** Slippage allowed on sells (bps): a sell whose price dumps more than this
      in the latency is refused and retried next batch. */
  sellSlipBps: number;
}

export const DEFAULT_PARAMS: Params = {
  minRealSol: 500_000_000n,
  maxRealSol: 30n * SOL,
  stake: 10_000_000n,
  minBuy: 10_000_000n,
  maxEntryAgeSlots: 2000,
  minBuyers: 8,
  minTrades: 5,
  minBought: 1n * SOL,
  maxCreateSlotBuyers: 10,
  maxDevBuy: 2n * SOL,
  maxBigSellBps: 3000n,
  maxSellRatioBps: 5000n,
  minRunupBps: 0n,
  maxRunupBps: 30000n,
  maxAdds: 0,
  addStepBps: 5000n,
  addDelaySlots: 100,
  addMinRq1: 10n * SOL,
  addStake1: 100_000_000n,
  addMinRq2: 30n * SOL,
  addStake2: 200_000_000n,
  addMinRq3: 50n * SOL,
  addStake3: 300_000_000n,
  tp1Bps: 1500n,
  tp1PartBps: 5000n,
  tpBps: 1000000n,
  slBps: 300n,
  trailArmBps: 5000n,
  trailBps: 2000n,
  maxHoldSlots: 100000,
  staleSlots: 10000,
  exitFlowLamports: 1_000_000_000_000n,
  buySlipBps: 100,
  sellSlipBps: 100,
};

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  vq0: bigint;
  vt0: bigint;
  vq: bigint;
  vt: bigint;
  rq: bigint;
  devBuy: bigint;
  createSlotBuyers: Set<Pubkey>;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  recent: Tick[];
  buysSent: number;
  spentSent: bigint;
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  lastBuySlot: number;
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  devSoldAtOpen: boolean;
  tookTp1: boolean;
}

/** What selling `tokens` against (vq, vt) would pay after curve fees. */
export function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

/** Price now over the create price, in bps (10000 = unchanged). */
function runupBps(c: Coin): bigint {
  if (c.vt <= 0n || c.vq0 <= 0n || c.vt0 <= 0n) return 0n;
  return (c.vq * c.vt0 * BPS) / (c.vt * c.vq0);
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const selling = new Set<Pubkey>(); // mints with a sell already in flight

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          vq: BigInt(e.virtual_quote_reserves),
          vt: BigInt(e.virtual_token_reserves),
          rq: 0n, // a fresh curve holds no real SOL yet (CreateEvent carries none)
          devBuy: 0n,
          createSlotBuyers: new Set(),
          trades: 0,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          bigSellBps: 0n,
          devSold: false,
          lastTradeSlot: e.slot,
          recent: [],
          buysSent: 0,
          spentSent: 0n,
          lastBuyVq: 0n,
          lastBuyVt: 1n,
          lastBuySlot: 0,
          done: false,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        c.vq = BigInt(e.virtual_quote_reserves);
        c.vt = BigInt(e.virtual_token_reserves);
        c.rq = BigInt(e.real_quote_reserves);
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          c.bought += sol;
          if (isDev && e.slot === c.createSlot) c.devBuy += sol;
          else if (!isDev) {
            c.buyers.add(e.user);
            if (e.slot === c.createSlot) c.createSlotBuyers.add(e.user);
          }
        } else if (isDev) {
          c.devSold = true;
        } else {
          c.soldByOthers += sol;
          const rqBefore = BigInt(e.real_quote_reserves) + sol;
          if (rqBefore > 0n) {
            const bps = (sol * BPS) / rqBefore;
            if (bps > c.bigSellBps) c.bigSellBps = bps;
          }
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
    }
  }

  /** Net lamports bought minus sold over the last FLOW slots, and its buyers. */
  function flow(c: Coin, slot: number): { net: bigint; buyers: number } {
    const from = slot - 50;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    const buyers = new Set<Pubkey>();
    for (const t of c.recent) {
      if (t.isBuy) {
        net += t.sol;
        if (t.user !== c.creator) buyers.add(t.user);
      } else net -= t.sol;
    }
    return { net, buyers: buyers.size };
  }

  function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && p.order.side === 'buy') return true;
    }
    return false;
  }

  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && p.order.side === 'sell') return true;
    }
    return false;
  }

  return {
    onBatch(state, batch) {
      readEvents(batch);
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();

      // Fold fills: harness closes drop the position, buys open tracking.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
          held.set(f.mint, {
            openedSlot: f.slot,
            txPaid: BigInt(f.tx_fee_lamports),
            best: 0n,
            devSoldAtOpen: coins.get(f.mint)?.devSold ?? false,
            tookTp1: false,
          });
        }
      }
      for (const mint of [...selling]) if (!hasPendingSell(state, mint)) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) held.delete(mint);
      }

      // --- Exits first: free the position slots before new entries. ---
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txPaid: tx, best: 0n, devSoldAtOpen: c?.devSold ?? false, tookTp1: false };
          held.set(mint, h);
        }
        const value = sellValue(pos.token_amount, c?.vq ?? 0n, c?.vt ?? 1n) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.best) h.best = value;
        let exit = false;
        if (basis > 0n) {
          // Partial take-profit at tp1: bank half, let the rest ride.
          if (!h.tookTp1 && value * BPS >= basis * (BPS + P.tp1Bps)) {
            const part = (pos.token_amount * P.tp1PartBps) / BPS;
            if (part > 0n && part < pos.token_amount) {
              orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: P.sellSlipBps });
              selling.add(mint);
              h.tookTp1 = true;
              h.best = 0n;
              continue;
            }
          }
          if (value * BPS >= basis * (BPS + P.tpBps)) exit = true;
          if (value * BPS <= basis * (BPS - P.slBps)) exit = true;
          // Wide trailing stop: only armed once the position is well up.
          if (h.best * BPS >= basis * (BPS + P.trailArmBps) && value * BPS <= h.best * (BPS - P.trailBps)) exit = true;
        }
        if (state.slot - h.openedSlot >= P.maxHoldSlots) exit = true;
        if (c !== undefined) {
          if (c.devSold && !h.devSoldAtOpen) exit = true; // creator dumping: leave now
          if (state.slot - c.lastTradeSlot >= P.staleSlots) exit = true;
          if (flow(c, state.slot).net < -P.exitFlowLamports) exit = true;
        }
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: P.sellSlipBps });
        selling.add(mint);
        if (c !== undefined) c.done = true;
      }

      // --- Entries and pyramid adds. ---
      let free = state.freeCashLamports();
      let open = state.committedPositionCount();
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.done || c.complete) continue;
        const age = state.slot - c.createSlot;
        const isAdd = c.buysSent > 0;
        if (!isAdd && age > P.maxEntryAgeSlots) {
          c.done = true;
          continue;
        }
        if (isAdd) {
          // Pyramid, R-gated: only a coin that has grown real reserves gets
          // more size. Tier i (0-based) needs R >= addMinRq(i+1).
          if (c.buysSent > P.maxAdds) continue;
          if (!state.positions.has(c.mint) || selling.has(c.mint) || hasPendingBuy(state, c.mint)) continue;
          if (state.slot - c.lastBuySlot < P.addDelaySlots) continue;
          if (c.vq * c.lastBuyVt * BPS < c.lastBuyVq * c.vt * (BPS + P.addStepBps)) continue;
          if (flow(c, state.slot).net < 0n) continue;
          const tier = c.buysSent - 1;
          const tierMinRq = tier === 0 ? P.addMinRq1 : tier === 1 ? P.addMinRq2 : P.addMinRq3;
          const tierStake = tier === 0 ? P.addStake1 : tier === 1 ? P.addStake2 : P.addStake3;
          if (c.rq < tierMinRq) continue;
          const maxAdd = state.maxBuyLamports(c.mint);
          const amount = tierStake < maxAdd ? tierStake : maxAdd;
          if (amount < P.minBuy || free < amount + tx) continue;
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlipBps });
          free -= amount + tx;
          c.buysSent += 1;
          c.spentSent += amount;
          c.lastBuyVq = c.vq;
          c.lastBuyVt = c.vt;
          c.lastBuySlot = state.slot;
          continue;
        }
        if (open >= state.hello.caps.max_open_positions) continue;
        if (c.rq < P.minRealSol || c.rq > P.maxRealSol) continue;
        if (c.devBuy > P.maxDevBuy) continue;
        if (c.trades < P.minTrades || c.buyers.size < P.minBuyers) continue;
        if (c.bought < P.minBought) continue; // needs real organic volume, not just a reserve print
        if (c.createSlotBuyers.size > P.maxCreateSlotBuyers) continue; // flushed bundle
        if (c.devSold) {
          c.done = true;
          continue;
        }
        if (c.bought > 0n && c.soldByOthers * BPS > c.bought * P.maxSellRatioBps) continue;
        if (c.bigSellBps > P.maxBigSellBps) continue;
        const runup = runupBps(c);
        if (runup < BPS + P.minRunupBps || runup > BPS + P.maxRunupBps) continue;
        // No flow screen at entry: at R~2 SOL the recent flow is noise, and
        // requiring it selects coins mid-spike, right before the retrace.
        const room = P.stake - c.spentSent;
        if (room < P.minBuy) continue;
        const maxBuy = state.maxBuyLamports(c.mint);
        const amount = room < maxBuy ? room : maxBuy;
        if (amount < P.minBuy) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlipBps });
        free -= amount + tx;
        c.buysSent += 1;
        c.spentSent += amount;
        c.lastBuyVq = c.vq;
        c.lastBuyVt = c.vt;
        c.lastBuySlot = state.slot;
        open += 1;
      }
      return orders;
    },
  };
}
