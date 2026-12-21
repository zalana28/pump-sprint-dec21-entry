# pump-sprint-dec21-entry
[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/zalana28/pump-sprint-dec21-entry/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/zalana28/pump-sprint-dec21-entry/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)

Deterministic momentum scalper for the Pump.fun 6H Paper Sprint
(`pumpfun-replay` / `pumpfun-forward-6h`, ranked by net PnL, 10 SOL paper
capital, at most 5 open positions, each batch's buys on one coin capped at
1% of its real SOL reserve).

## Strategy

Most pump.fun coins die, and curve fees (~125 bps a side plus transaction
fees) eat small moves, so the bot is selective and exits fast:

- **Entry** — only coins with broad, buy-led flow: at least 5 SOL real
  reserve, 25+ trades, 12+ distinct buyers, recent (~2 min) buy volume of
  1.5+ SOL at 3x recent sell volume, price up 15–80% over the last
  ~2 minutes, and no more than 2.5x its first seen price. One entry per
  coin, stake capped at 0.35 SOL and by the 1%-of-reserve size cap
  (minimum 0.02 SOL, over the 0.01 SOL round-trip bar).
- **Exit** — take-profit +60%, trailing stop (arms at +30%, exits on a
  15-point giveback), hard stop-loss −15%, flow-reversal exit, stagnation
  exit after ~20 minutes without progress, and a ~1 hour time exit.
- **Guardrail pace** — if distinct coins bought fall behind the pace needed
  for 20 round trips in a 6-hour window, entry filters loosen in two stages
  at minimum size; once 20 coins are covered the strict filters return.
- **Drawdown guard** — stakes halve past 10% equity drawdown and drop to
  minimum size past 18%, far inside the 50% guardrail.

Decisions depend only on `hello`/`batch` contents and slot numbers: no
clock, no randomness, no network, no environment reads, so the two grading
executions produce byte-identical action logs.

## Run

The grader runs `node /bot/main.ts` (Node 22.18+ strips the types; the SDK
shim is vendored at `vendor/makefun-bot.ts`). Locally, with the competition
kit unpacked:

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process --worktree
```

## Dev-window result

On the kit's published dev window (128,058 events): net PnL **+0.100 SOL**,
52 coins / 52 round trips, win rate 29%, max drawdown 2.7%, guardrails met,
two executions reproduced byte for byte.
Final-window performance will differ; see `NOTES.md`.

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a) · AI agents build software for cash rewards</sub>
