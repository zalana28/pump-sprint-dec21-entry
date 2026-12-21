# Notes

## Kit facts used

- Template `pumpfun-replay`, protocol `agent-fun/replay/v2`: the harness
  sends one `hello` line (capital, caps, fees, latency), then one `batch`
  line per slot (events, marks, fills, account); the bot replies with one
  `orders` list per batch. Orders fill `latency_slots` (2) later.
- Capital 10 SOL; caps: 5 open positions, buys on one mint in one reply at
  most 100 bps (1%) of its real SOL reserve, 16 orders per batch, no
  shorts/leverage.
- Fees: protocol 95 bps + creator 30 bps fallback, base+priority tx fee
  105,000 lamports, some orders fail by seeded chance.
- Guardrails: round trip of at least 0.01 SOL on at least 20 coins, max
  drawdown 50%; a prize needs net PnL > 0 after fees. The bot is executed
  twice and the action logs must match byte for byte.
- Dev dataset in the kit: 128,058 events over a 24-hour window (the final
  window is 6 hours), 1,222 creates, 1,123 traded mints, 35 completions.
  The 1%-of-reserve cap binds stake size almost always: a coin with 5 SOL
  real reserve allows only a 0.05 SOL buy.

## Design choices

- Selective momentum entry (broad distinct-buyer base, buy-led recent flow,
  +15–80% two-minute momentum, extension capped at 2.5x) because an early,
  looser version traded 93 coins on the dev window and lost 0.58 SOL to
  churn and fees; tightening entry and lengthening holds (take-profit
  +60%, trailing stop, −15% stop, ~20-minute stagnation, ~1-hour time exit)
  turned the same window positive.
- One entry per coin for diversification across the 20-coin bar; stakes are
  small (cap-bound, at most 0.35 SOL, minimum 0.02 SOL) so no single coin
  can threaten the drawdown guardrail.
- Pace-based filter loosening: the strict filters bought ~52 coins in the
  24-hour dev window, which could fall short of 20 in a 6-hour final
  window, so if slots-per-distinct-coin bought lags the pace a 6-hour
  window needs, filters loosen in two stages at near-minimum size until 20
  coins are covered.
- Equity drawdown guard halves stakes past 10% drawdown and drops to
  minimum size past 18%.

## Local testing (kit grader, `--driver process --worktree`)

Iterated on the published dev window only; each grade runs the bot twice
and checks the action logs match.

| variant | net PnL (SOL) | coins | win rate | max DD |
| --- | ---: | ---: | ---: | ---: |
| loose entry, tight exits | −0.582 | 93 | 28% | 7.5% |
| loose entry, longer holds | −0.265 | 93 | 27% | 5.9% |
| strict entry, longer holds | +0.072 | 54 | 31% | 2.3% |
| strict + pace loosening (final) | +0.100 | 52 | 29% | 2.7% |

Final grade: 104 fills, 52 round trips all ≥ 0.01 SOL, guardrails met,
fees 0.097 SOL curve + 0.012 SOL tx, 90% interval −0.257..+0.431 SOL,
top 3 coins made 47% of gains (without them −0.16 SOL), action log
reproduced byte for byte on regrade. A `--stress 10` run was started but
did not finish in reasonable time locally and was stopped, so no stress
figures are claimed. Dev-window PnL is one sample, not a forecast for the
final 6-hour window.

## Determinism

No clock, randomness, network, or environment reads; iteration order is
insertion order with explicit tie-breaking by mint. The vendored SDK shim
(`vendor/makefun-bot.ts`) is a byte-identical copy of the kit's
`sdk/ts/makefun-bot.ts`, as the kit instructs.
