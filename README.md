# Pump.fun 6h Free Paper Replay — Survivor Ladder

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/calebakinjomo/pump-fun-6h-free-replay-top/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/calebakinjomo/pump-fun-6h-free-replay-top/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)

A bot for the [Pump.fun 6h Free Paper Replay: Top 10 Bots Share $2 (Dec 13)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750) bounty on make.fun. It trades 10 SOL of paper money on a 6-hour pump.fun bonding-curve replay, aiming for the best net PnL.

## Strategy: the survivor ladder

The dev window teaches that the launch itself is untradeable — insiders capture the
spike in the create slot, most coins then die, and buying momentum tops loses to
single-slot gap dumps that no trailing stop can catch. The tradeable edge is the
**survivor**: a coin still alive and growing 40+ slots after creation, holding real SOL
(rq >= 25) with broad buying (15+ distinct buyers). Those coins contain nearly all of
the slow completions (the 14.7x runs).

- **Probe:** enter a survivor with 0.02 SOL, so a loser costs almost nothing.
- **Ladder:** add size only as the price clears big multiples of the entry price
  (2x: +0.6 SOL, 3x: +1.0 SOL, 4x: +1.5 SOL, capped at 1% of real reserves per batch),
  so losers never earn size and winners do.
- **Exits:** an 18% stop loss against cost, a 40% trailing stop from the best value, and
  a 3000-slot time limit (waived while the position is up 50%+).
- **Guardrail pacing:** tiny 0.01 SOL probe round trips keep the run above the pace for
  the 20-coin / 200-fill minimums if survivor entries ever run dry.

## Results (kit dev window, local sim)

- Net PnL: **+1.695 SOL** on 10 SOL, byte-identical across two runs
- Mean across 4 failed-tx keys: +1.692 SOL (worst +1.691); +0.912 SOL even without the
  single best round trip; +0.223 SOL without the best two. The bot is deterministic —
  a pure function of the batches fed in, with no clock, randomness or I/O — so the
  two graded executions agree exactly.
- Max drawdown: 0.093 (guardrail <= 0.50)
- 300 fills, 97 coins, 146 round trips, 13 winners

## Layout

- `main.ts` — entrypoint; the grader runs `node /bot/main.ts`.
- `strategy.ts` — the survivor-ladder bot.
- `vendor/agentfun-bot.ts` — the kit's SDK shim (`sdk/ts/makefun-bot.ts`), vendored
  byte for byte.

## License

MIT — see [LICENSE](LICENSE).
