# Token Launch Radar — Empirical Peer-Calibrated Pre-Token Desk

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/phil26-tech/token-radar-empirical/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/phil26-tech/token-radar-empirical/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Deterministic Node 22 token launch radar built for [make.fun's `token-radar-01` bounty](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01).

## Highlights
- **100% Watchlist + Early Radar Coverage**: Ranks all 40 watchlist protocols (`>= $50M` TVL) plus 138 clean below-floor pre-token protocols (`178` ranked total), cleanly separated from `119` live-token peer comps.
- **Empirical Bayes Peer-Calibrated Valuation**: Fits category `MCAP / TVL` P25/P50/P75 multiples directly from the snapshot's 119 non-CEX live-token peers with shrinkage toward the global median (`k = 5`), combined with TVL scale elasticity, 7-day momentum (`tanh`), operating maturity, and multi-chain footprint — zero hardcoded protocol names.
- **Quantified 5-Step Farm Plans**: Chain-aware gas & minimum capital calibration, category-specific DeFi mechanics, secondary-chain gas checks, momentum/outflow risk guards, and explicit Cost/Time/Risk metadata per step.
- **Offline Editorial Dashboard**: Interactive filtering, sorting, live Model Sandbox sliders, SVG Category Chart, SVG Bear–Bull Valuation Band, and Live-Token Peer Comps tab (`41 KB` total dashboard source, zero external network URLs).

## Run Locally
```bash
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
```
