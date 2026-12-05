---
name: portfolio-risk-report
description: Generate a read-only point-in-time portfolio risk report covering factor exposures, volatility, VaR/CVaR, drawdown, concentration, liquidity, and macro stress scenarios with evidence-linked metrics. Use when auditing holdings risk without executing trades or hedges.
---

# Portfolio Risk Report

## Scope and Safety Invariants

- Read-only risk analytics only — never execute hedges, rebalances, orders, payments, or cash transfers (`trade`, `payment`, and `transfer` are `never`-class).
- Every market price, macro series, and crypto benchmark query MUST enforce `asOf`. Historical reports must never query live-only snapshots (`FINANCE_AS_OF_UNSUPPORTED`).
- State the `asOf` date, valuation currency, and non-advice disclaimer prominently.

## Procedure

1. **Validate holdings input.**
   - Check position weights, long/short gross and net exposure, cash weight, currency mapping, and missing identifiers using the `data` verifier.
2. **Fetch point-in-time return and macro series.**
   - Pull aligned historical prices (`market_data_cn_hk_bars`, `market_data_gateway_bars`, `market_data_ccxt_ohlcv`) and macro rate/spread factors (`market_data_fred_series`) strictly `<= asOf`.
   - Verify no delisted or stale price rows are silently forward-filled across missing dates without disclosure.
3. **Compute core risk metrics in Python (`numpy`, `scipy`, `statsmodels`, `pandas`).**
   - **Volatility & Tail Risk:** annualized realized volatility, historical and Cornish-Fisher 95%/99% VaR and Expected Shortfall (CVaR), maximum drawdown, and drawdown duration.
   - **Concentration & Liquidity:** top-5 / top-10 weight share, Herfindahl-Hirschman Index (HHI), sector/region/currency breakdown, and days-to-liquidate at conservative ADV participation (e.g., 10% of 20-day ADV).
   - **Factor & Stress Scenarios:** beta to equity/rate/FX/crypto benchmarks, interest-rate shock (+100 bps), equity drawdown (-20%), and historical crisis replay.
4. **Link evidence and deliver report.**
   - Attach SHA-256 dataset hashes and `asOf` watermarks to `ctx.evidence`.
   - Present risk breaches and concentration warnings objectively as analytical findings (never executable trade instructions).
