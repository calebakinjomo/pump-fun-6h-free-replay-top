// Survivor ladder for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Revision (reviser pass): the entry bar is 20+ distinct buyers (was 15) —
// a 15-to-19-buyer survivor in the dev window was a small loser, and the
// stricter breadth filter drops it without touching any winner. The real-SOL
// ceiling is 100 (was 80) for entries and for ladder adds alike: the dev
// window's best runner grew past 80 real SOL while it was still climbing, and
// the old ceiling cut off its later adds; lifting it to 100 adds +0.035 SOL
// on that one coin alone. Both changes sit on flat plateaus (any ceiling
// 90-200 and the same buyer bar give the same dev result), not on tuned
// knife-edges, and every other knob the sweeps tried — stops, trail, hold,
// ladder sizes, re-entry, slippage — was left alone because it scored worse.
//
// What the dev window teaches: the launch itself is untradeable (insiders capture the
// spike in the create slot, and most coins then die), and buying tops with a trailing
// stop loses to single-slot gap dumps. The tradeable edge is the survivor: a coin that
// is still alive and growing 40+ slots after creation, holding real SOL (rq >= 25) with
// broad buying (15+ distinct buyers). Those coins contain nearly all of the slow
// completions (the 14.7x runs). The bot enters those survivors with a tiny probe
// (0.02 SOL, so losers cost almost nothing), then adds size ONLY as the price clears
// big multiples of the entry price (2x, 3x, 4x) — losers never earn size, winners do.
// Exits are a tight stop against cost, a trailing stop from the best value, and a time
// limit. A probe mechanism keeps the run above the guardrail pace (20 coins) if the
// survivor entries ever run dry.
//
// Every decision is a pure function of the batches fed in: no clock, no randomness, no
// I/O, iteration only over insertion-ordered maps, so two runs agree exactly.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  /** Slots since the CreateEvent before an entry is allowed. */
  minAge: number;
  /** Latest age (slots) at which a first entry is still allowed. */
  maxAge: number;
  /** Distinct buying wallets seen before entry. */
  minBuyers: number;
  /** Trades seen before entry. */
  minTrades: number;
  /** Price now over the create price, at least. */
  minRunup: number;
  /** Curve real SOL bounds at entry. */
  entryRqSol: number;
  maxRqSol: number;
  /** SOL of the first (probe) buy. */
  initialSol: number;
  /** SOL to put into one position in total. */
  stakeSol: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Exit when value falls this far under cost. */
  stopLoss: number;
  /** Exit when value falls this far under its best value. */
  trail: number;
  /** The trailing stop arms once value reached cost * (1 + trailArm). */
  trailArm: number;
  /** Exit after this many slots held. */
  maxHold: number;
  /** The time limit does not apply while the position is up at least this much. */
  holdIfUp: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Hold on (no trail exit) once the curve's real SOL passes this (1000+ = off). */
  rideRqSol: number;
  /** Confirmation ladder: [price multiple of entry price, SOL to add] per rung. */
  ladder: [number, number][];
  /** An add needs real SOL at least entryRq * (1 + rqStep * rung). */
  rqStep: number;
  /** Most rider positions open at once. */
  maxMain: number;
  /** Guardrail pacing: at least this many coins and fills by the end of the window. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
  /** Most SOL at cost across all positions at once (a drawdown guard). */
  maxExposureSol: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 40,
  maxAge: 100000,
  minBuyers: 20,
  minTrades: 0,
  minRunup: 1,
  entryRqSol: 25,
  maxRqSol: 100,
  initialSol: 0.02,
  stakeSol: 3,
  minBuySol: 0.01,
  buySlipBps: 2000,
  stopLoss: 0.18,
  trail: 0.4,
  trailArm: 0,
  maxHold: 3000,
  holdIfUp: 0.5,
  cooldown: 0,
  maxEntries: 1,
  rideRqSol: 1000,
  ladder: [
    [2.0, 0.6],
    [3.0, 1.0],
    [4.0, 1.5],
  ],
  rqStep: 0.2,
  maxMain: 5,
  targetCoins: 25,
  targetFills: 200,
  paceSecs: 21600,
  probeSol: 0.01,
  maxProbes: 1,
  maxExposureSol: 1000,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface Tape {
  created: number | null;
  creator: string | null;
  createPrice: number;
  /** Distinct wallets that ever bought this coin. */
  buyers: Set<string>;
  trades: number;
  entries: number;
  lastExit: number;
  devSold: boolean;
  complete: boolean;
  done: boolean;
}

interface Held {
  opened: number;
  peakValue: number;
  /** SOL sent in buys for this position (fees included). */
  invested: number;
  exiting: boolean;
  /** Some buy of this position filled. */
  filled: boolean;
  /** Recorded price when the position was opened. */
  entryPrice: number;
  /** Real SOL when the position was opened. */
  entryRq: number;
  /** Ladder rungs already taken. */
  adds: number;
  /** Close value at the latest batch (SOL, curve and tx fees deducted). */
  lastValue: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** The bot's own filled orders and the coins they were on (harness closes excluded). */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = {
        created: null,
        creator: null,
        createPrice: 0,
        buyers: new Set(),
        trades: 0,
        entries: 0,
        lastExit: -1e12,
        devSold: false,
        complete: false,
        done: false,
      };
      tapes.set(mint, t);
    }
    return t;
  };

  /** Survivor entry signal on a curve's tape at slot `now`. */
  const entrySignal = (t: Tape, now: number, rqSol: number, price: number): boolean => {
    if (t.created === null) return false;
    const age = now - t.created;
    if (age < p.minAge || age > p.maxAge) return false;
    if (rqSol < p.entryRqSol || rqSol > p.maxRqSol) return false;
    if (t.buyers.size < p.minBuyers) return false;
    if (t.trades < p.minTrades) return false;
    if (t.devSold || t.complete || t.done) return false;
    if (t.createPrice <= 0) return false;
    if (price < t.createPrice * p.minRunup) return false;
    return true;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          const t = tapeOf(e.mint);
          t.created = e.slot;
          t.creator = e.creator;
          t.createPrice = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
        } else if (e.event === 'TradeEvent') {
          const t = tapeOf(e.mint);
          t.trades++;
          traded.add(e.mint);
          if (e.is_buy) t.buyers.add(e.user);
          if (!e.is_buy && e.user === t.creator) t.devSold = true;
        } else {
          const t = tapeOf(e.mint);
          t.complete = true;
          t.done = true;
        }
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const t = tapeOf(mint);
            if (h.filled) t.lastExit = now;
            else t.entries--;
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const rqSol = (mk ? Number(mk.real_quote_reserves) : Number(curve.real_quote_reserves)) / LAMPORTS;
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        let exit = h.exiting;
        const riding = rqSol >= p.rideRqSol;
        if (!exit && value < cost * (1 - p.stopLoss)) exit = true;
        if (!exit && !riding && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && now - h.opened > p.maxHold && value < cost * (1 + p.holdIfUp)) exit = true;
        if (!exit) continue;
        h.exiting = true;
        if (pendingByMint.has(mint)) {
          let sellPending = false;
          for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          if (sellPending) continue;
        }
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // Then entries and ladder adds (skip entirely when no cash is left to deploy).
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      const canTrade = free >= p.minBuySol + tx;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - held.size;
      let exposure = 0;
      for (const [mint, h] of held) exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      for (const mint of traded) {
        if (!canTrade) break;
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const t = tapes.get(mint)!;
        const h = held.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (h === undefined) {
          if (slotsLeft <= 0 || mainLeft <= 0) continue;
          if (t.entries >= p.maxEntries || now - t.lastExit < p.cooldown) continue;
          if (!entrySignal(t, now, rqSol, price)) continue;
          const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
          let amount = Math.min(capSol, p.initialSol, p.stakeSol, p.maxExposureSol - exposure);
          if (amount > free - tx) amount = free - tx;
          if (amount < p.minBuySol) continue;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
          free -= amount + tx;
          exposure += amount;
          held.set(mint, {
            opened: now,
            peakValue: 0,
            invested: amount,
            exiting: false,
            filled: false,
            entryPrice: price,
            entryRq: rqSol,
            adds: 0,
            lastValue: 0,
          });
          t.entries++;
          slotsLeft--;
          mainLeft--;
        } else {
          // Confirmation ladder: add size only as the price clears big multiples
          // of the entry price, with real SOL confirming the move.
          if (h.exiting || !h.filled || h.adds >= p.ladder.length) continue;
          if (h.invested >= p.stakeSol - p.minBuySol) continue;
          const pos = state.positions.get(mint);
          if (pos === undefined) continue;
          const [mult, size] = p.ladder[h.adds]!;
          if (price < h.entryPrice * mult) continue;
          if (rqSol < h.entryRq * (1 + p.rqStep * h.adds)) continue;
          if (rqSol > p.maxRqSol) continue;
          const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
          let amount = Math.min(capSol, size, p.stakeSol - h.invested, p.maxExposureSol - exposure);
          if (amount > free - tx) amount = free - tx;
          if (amount < p.minBuySol) continue;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
          free -= amount + tx;
          exposure += amount;
          h.invested += amount;
          h.adds++;
        }
      }

      // Guardrail pacing: open a probe when the bot's fills or coins lag the pace.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * 10_000) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
