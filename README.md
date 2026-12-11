# Survivor Pyramid — Pump.fun 6h Paper Sprint

[![Competition](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![Rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/RealOverGrow/makefun-pump-fun-6h-sprint/rank.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![Reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/RealOverGrow/makefun-pump-fun-6h-sprint/reward.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

A deterministic paper-trading bot for make.fun's `pumpfun-replay/v2` harness.
It trades 10 SOL of paper money on a live 6-hour Pump.fun replay and is scored
strictly by net PnL (lamports), higher is better.

## Strategy: survivor pyramid

Most pump.fun coins die within minutes; a small minority run 5–15x toward
graduation (85 SOL of real reserves). Buying every launch loses to fees (125
bps of curve fees per side plus a flat tx fee per order), so this bot is picky
at entry and then concentrates into the coins that survive:

- **Selective entry.** A launch is bought only once its real SOL reserve has
  crossed 0.5 SOL, with ≥8 distinct non-creator buyers, ≥1 SOL of organic
  buys, no creator sale, no single large early sell, at most 10 distinct
  buyers in the create slot (a bundled first-slot crowd is a dump waiting to
  happen), and a price run-up of at most +300% from create — momentum
  confirmed, top not chased. First tranche: 0.01 SOL.
- **No adds.** A tested R-gated pyramid (adding 0.1–0.3 SOL as the curve
  grew past 10/30/50 SOL of real reserves) lost 2.5 SOL where the no-adds
  version lost 0.3: by the time a curve holds that much real SOL the move is
  mostly over (the median coin sits at half its R=30-crossing price 2,000
  slots later), so adds bought tops. This version never adds.
- **Exits.** Partial take-profit at +15% (bank half), a tight stop at −3%, a
  trailing stop once +50% (exit on a 20% pullback from the best value seen),
  immediate exit when the creator sells, plus staleness and max-hold exits
  so dead coins never sit in a position slot.
- **Tight slippage.** 1% on buys and sells: a buy whose price jumps in the
  2-slot latency is refused rather than chased, and a sell whose price dumps
  in the latency is retried next batch.
- **Guardrails.** At most 5 open positions, no shorts, no leverage; every
  round trip is ≥ 0.01 SOL and the bot trades far more than the 20-coin
  minimum. Fully deterministic: no clock, no environment, no randomness — two
  runs produce byte-identical action logs.

## Files

- `main.ts` — entrypoint, run by the grader as `node /bot/main.ts` (Node 22
  strips the types; no build step, no dependencies).
- `strategy.ts` — the survivor-pyramid strategy and its parameters.
- `vendor/shim.ts` — the replay/v2 wire plumbing (JSON lines on stdin/stdout),
  written for this bot.

## Run locally

Grade on the kit's dev data with the kit's own grader (from the unpacked kit
directory):

```sh
node cli/makefun.mjs grade-local --kit . --bot <path-to-this-repo> --driver process
```

## License

MIT — see [LICENSE](LICENSE).
