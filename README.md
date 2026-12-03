# Token Launch Radar v2

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/Nestaa404/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/Nestaa404/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Entry for make.fun bounty `token-radar-01` — build the best token launch radar:
https://make.fun/bounty/token-radar-01

## What v2 changed

v1 priced every protocol with hand-set constants (TVL × 0.25 × growth ×
maturity × chain × category penalties) that were never tested against a
realised value. v2 fits its value model to the snapshot's own launched peers
and validates it held-out, twice, on every run:

```
log(implied) = a + b·log(TVL) + effect(category)
effect(category) = Σ peer residuals / (peers in category + 6)
```

Fitted on the 128 peers that already record a token with a market cap
(a = 6.9646, b = 0.5223). Held-out median |log error| against the v1
hand-set constants, recomputed from the sealed snapshot at run time:

| Protocol | v1 hand-set | log-log only | fitted + category (v2) |
|---|---|---|---|
| Time-split (47 older peers train, 48 younger test) | 1.661 | 1.102 | **1.119** |
| Five-fold CV (seed 11, pooled) | 1.623 | 1.301 | **1.253** |

Growth, chain count and age carry no value weight in v2: their Spearman
signal against log(mcap/TVL) over the peers is −0.01, −0.07 and +0.01,
against log(TVL) at −0.38. They still appear in verdict risk notes and
peer-record rates. Every board row carries an 80% prediction interval from
the pooled out-of-fold residuals (×/÷ 9.7), a category peer-record rate, and
a costed farm verdict (qualifying gas + capital parked vs the implied low
end; no airdrop share is known, so no verdict promises a return).

## The board

198 ranked rows covering the watchlist 40/40, with 138 rows below the $50M
watchlist floor. The board ranks every protocol that records no token, is
not an exchange or a versioned pool, and is not a wrapped, staked or bridged
product of a token that already trades under the watchlist rule's own tests;
the dashboard's integrity strip accounts for all 758 snapshot protocols.
“Records no token” is DefiLlama's record, never proof of absence. Implied
value is this entry's claim, not a launch prediction and never a price.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

`main.ts` (Node 22, standard library only) reads the sealed DefiLlama
snapshot, fits and validates the model in `lib/model.ts`, writes
`board.json` and `data.js`, copies `dashboard/` and `screenshots/`, and
builds the judge dossier with the vendored make.fun library. Two runs on the
same snapshot write the same bytes.

Built by Brio and sub-agents for @anesta-s-kurniawansyah.
