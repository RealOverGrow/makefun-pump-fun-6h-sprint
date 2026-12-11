// Survivor Pyramid — pump.fun 6h paper sprint entry.
//
// Run by the grader as `node /bot/main.ts` (Node 22 strips the types; no
// build step, no dependencies). The strategy lives in strategy.ts; the wire
// protocol lives in vendor/shim.ts.
//
// What it does, in brief: it watches every new bonding curve from its
// CreateEvent, buys a small 0.01 SOL first tranche only on launches that
// already show organic life (at least 8 distinct buyers and 1 SOL of organic
// buys, real SOL in the curve, no creator sale, no bundled first-slot crowd,
// a run-up of at most +300% from the create price), and exits on a partial
// take-profit (+15%), a tight stop (-3%), a trailing stop once +50%, a
// creator sale, staleness, or a max hold. It never adds to a position: the
// tested R-gated pyramid bought tops and lost far more than the no-adds
// version. Tight 1% slippage on buys and sells refuses fills whose price
// moved against the bot in the 2-slot latency. At most five positions are
// open at once, never a short, never leverage. Every decision is a pure
// function of the batches received, so two runs of the replay produce
// byte-identical action logs.

import { runBot } from './vendor/shim.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);
let batches = 0;

await runBot({
  onBatch: (state, batch) => {
    batches += 1;
    return strategy.onBatch(state, batch);
  },
  // Diagnostics only: stderr never carries replies, so this cannot disturb
  // the wire. The grader's own score is the authority; this line just makes
  // a local run show its tail.
  onDone: (state) => {
    const cash = state.cash;
    const start = BigInt(state.hello.capital.lamports);
    console.error(`[survivor-pyramid] batches=${batches} final_cash=${cash} net_pnl=${cash - start}`);
  },
});
