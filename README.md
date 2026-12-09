# Token Launch Radar v4

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/Nestaa404/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/Nestaa404/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Entry for the make.fun bounty `token-radar-01` — build the best token
launch radar: https://make.fun/c/token-radar-01

## What v4 changed

v3 ranked by expected value but measured its odds with a single
category rate and showed no evidence on the cover. v4 keeps the
expected-value board and rebuilds both models and the proof:

1. **Value: Huber-mean category offsets on a giant-downweighted
   line.** The log-log size line is fitted with weights
   `exp(-0.06·(ln TVL − mean))` so the largest peers pull it a
   little less, and each category offset is the Huber mean
   (δ 1.345) of its peers' residuals, shrunk `n/(n+20)` — robust
   where v3's plain mean was dragged by outlier peers.
2. **Odds: a ridge logit over the peers' record.** Size, no-token
   age, chains, momentum and category (penalised 3λ), trained on
   the 442 protocols that pass the product screen. Odds are the
   cross-sectional record of how often peers record a token — a
   record, not a launch promise, and the dashboard says so.
3. **Evidence first.** The cover carries the out-of-sample miss
   (×2.90 / ×3.20), the 758-protocol ledger (198 ranked = 40
   watchlist + 20 off-list above the floor + 138 early; 416
   live-token; 144 set aside with named examples), an integrity
   line the page itself verifies by refitting the model in the
   browser (198/198 rows recomputed, checksum matches
   `board.json`), term ladders with rejected placebos, calibrated
   P25–P75 / P10–P90 bands, bootstrap rank ranges, and farm
   economics net of gas and carry per plan hour.

```
implied  = exp(a + b·ln TVL + offset(category))
(a, b)   = WLS with w = exp(-0.06·(ln TVL − mean)) on 128 peers
offset   = huber_mean(peer residuals, δ 1.345) · n/(n+20)
odds     = ridge logit λ=10 on the 442 screened protocols
EV       = implied × odds        (board ranks by EV)
```

Fitted at run time (a = 6.9959, b = 0.5205). The board's published
`implied_value_usd` is the EV, so the board is sorted by the number
it prints; model-implied value, odds, rank range and the calibrated
band are carried per row.

## Validation (held out five ways, recomputed every run)

Median |log error| of peer market-cap prediction; lower is better.
The runtime recomputes every protocol from the sealed snapshot on
each run (the CV shuffle reproduces Python's `random.Random`
order), and `analysis/reproduce_gate.py` reproduces the same
figures independently, including a per-row EV check of the built
board (198/198).

| Protocol | v1 hand-set | v2 (k = 6) | v3 (k = 20) | v4 (radar-4) |
|---|---|---|---|---|
| Time-split (47 older → 48 younger peers) | 1.661 | 1.119 | 1.102 | **1.065** |
| Five-fold CV, seed 11 (n = 128) | 1.623 | 1.344 | 1.175 | **1.164** |
| CV repeats, median of seeds 1–5 | 1.623 | — | 1.225 | **1.218** |
| Walk-forward | 1.661 | — | 1.132 | **1.049** |
| Leave-one-out | 1.623 | — | 1.290 | **1.238** |

v4 beats v3 on all five protocols. Odds on the screened 442:
v4 logit CV AUC **0.763** / Brier **0.198** vs v3's category rate
0.604 / 0.235 (base-rate Brier 0.247). Placebos are rejected on the
dashboard: shuffled categories degrade CV to 1.281, shuffled
labels give AUC 0.439. Interval honesty: the P25–P75 band stated
50% measures 58.3% on the time-split, P10–P90 stated 80% measures
79.2%; the 80% width is ×/÷10.7. Rank ranges come from 200
bootstrap refits (fixed seed).

## The board

- 198 protocols ranked: every protocol the snapshot records no
  token for, minus exchanges, wrapped/staked/bridged product
  categories, versioned pools and wrapped/staked names. Watchlist
  coverage 40/40; 138 rows sit below the $50M floor and are ranked
  anyway — the floor is a floor, never a ceiling.
- Each row: rank range, no-token age, if-it-launches value with
  its P25–P75 band inline, odds bar, expected value, and a
  net-of-fees verdict with net $/hour. Sliders for plan capital,
  drop share and horizon recompute every verdict; CSV/JSON export.
- Farm plans are timed (steps · hours · horizon days) with gas per
  chain printed as an assumption. Net/hour = (drop share × EV ×
  capital / farmers' capital − gas − carry) / plan hours, farmers'
  capital assumed 15% of TVL.
- The page refits both models in the browser from embedded
  snapshot rows and prints the checksum it computes next to the
  one in `board.json` (`f08e60cd`).

## Run it

```
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input /input/snapshot.json
```

Node 22, standard library only. Writes `board.json`, `data.js`,
`dashboard/`, `screenshots/` and `dossier.json` (via the kit's
`vendor/makefun-board.ts`) into the output directory. Two runs on
the same snapshot are byte-identical. Verify locally with
`python3 analysis/check_gate.py out`.

## Layout

- `main.ts` — entry point: snapshot in, board + dashboard + dossier out
- `lib/model.ts` — value and odds models, validation, bootstrap, farm plans
- `dashboard/` — static page (no network): cover evidence, board, detail, filters
- `screenshots/` — cover, detail and filtered views of the dashboard
- `vendor/makefun-board.ts` — the kit's dossier library, copied byte for byte
- `analysis/reproduce_gate.py` — independent gate reproduction + EV check
- `analysis/check_gate.py` — the scorer-shaped local checks

MIT licensed. Not financial advice.
