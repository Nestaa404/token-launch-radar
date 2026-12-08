# Token Launch Radar v3

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/Nestaa404/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/Nestaa404/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Entry for the make.fun bounty `token-radar-01` — build the best token
launch radar: https://make.fun/c/token-radar-01

## What v3 changed

v2 fitted its value model to the snapshot's launched peers but ranked
the board by model-implied value alone, and shrank category effects
with k = 6. Held out, that shrinkage was too aggressive for 128
peers: the category effect overfit. v3 makes two changes, both
measured before they were adopted:

1. **Stronger category shrinkage, k = 20.** The category effect
   stays in the model, pulled harder toward zero.
2. **The board is ranked by expected value** — model-implied value
   multiplied by the category's token-record rate, shrunk toward
   the universe rate. A large protocol in a category that rarely
   records a token (Risk Curators: 5/39) no longer outranks a
   slightly smaller one whose peers actually launch.

```
log(implied)  = a + b·log(TVL) + effect(category)
effect(cat)   = Σ peer residuals in cat / (peers in cat + 20)
rate(cat)     = (protocols in cat recording a token + 10 × 416/758) / (n in cat + 10)
expected value = implied × rate(cat)
```

Fitted at run time on the 128 peers that record a token with a
market cap (a = 6.9646, b = 0.5223). The board's published
`implied_value_usd` is the expected value, so the board is sorted
by the number it prints; model-implied value, the raw token record
(x/y), the shrunk rate and the expected value are all shown per
row in the dashboard and in `board.json`.

## Validation (held out twice, recomputed every run)

Median |log error| of peer market-cap prediction; lower is better.
Spearman is the rank correlation of predicted vs realised market
cap. The runtime recomputes both protocols from the sealed
snapshot on every run (the five-fold shuffle reproduces Python's
`random.Random(11)` order), and an independent Python reproduction
gives the same figures.

| Protocol | v1 hand-set | v2 (k = 6) | v3 (k = 20) | log-log only |
|---|---|---|---|---|
| Time-split (47 older peers train → 48 younger test) | 1.661 (ρ 0.34) | 1.119 (ρ 0.31) | **1.102 (ρ 0.34)** | 1.102 (ρ 0.35) |
| Five-fold CV (seed 11, pooled, n = 128) | 1.623 (ρ 0.44) | 1.344 (ρ 0.39) | **1.175 (ρ 0.41)** | 1.248 (ρ 0.41) |

v3 beats v2 on both protocols (time-split 1.102 < 1.119; five-fold
1.175 < 1.344) — the gate this entry had to pass before it was
submitted. The 80% interval on every row is ×/÷ 11.1, from the
five-fold q80 held-out error (2.41 in log space): launch values
are hard to pin down, and the radar shows that width instead of a
false-precision point.

## The board

- 198 protocols ranked: every protocol the snapshot records no
  token for (both `gecko_id` and `symbol` empty), minus exchanges,
  wrapped/staked/bridged product categories, versioned pools and
  wrapped/staked names. Watchlist coverage 40/40; 138 rows sit
  below the $50M floor and are ranked anyway — the floor is a
  floor, never a ceiling.
- Integrity strip on the dashboard: watchlist coverage, board
  size, every exclusion with its reason and count, the snapshot
  date (2026-11-14), and the honest label "records no token".
- Farm verdicts (Farm first 6 · Worth farming 46 · Speculative 88
  · Skip for now 58) score expected value, the category token
  record, scale, momentum as an activity signal, peer-evidence
  thickness and track record — each verdict lists its points.
  Farm plans carry labelled planning assumptions for gas,
  capital and hold time.
- The token-record rate is a cross-sectional record of a
  category, not a launch probability for any single protocol.

## Run it

```
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input /input/snapshot.json
```

Node 22, standard library only. Writes `board.json`, `data.js`,
`dashboard/`, `screenshots/` and `dossier.json` (via the kit's
`vendor/makefun-board.ts`) into the output directory. Two runs on
the same snapshot are byte-identical.

## Layout

- `main.ts` — entry point: snapshot in, board + dashboard + dossier out
- `lib/model.ts` — the fitted expected-value model, validation, verdicts, farm plans
- `dashboard/` — static page (no network): board, detail view, filters, method
- `screenshots/` — board, detail and filtered views of the dashboard
- `vendor/makefun-board.ts` — the kit's dossier library, copied byte for byte
- `analysis/reproduce_gate.py` — the independent gate reproduction

MIT licensed. Not financial advice.
