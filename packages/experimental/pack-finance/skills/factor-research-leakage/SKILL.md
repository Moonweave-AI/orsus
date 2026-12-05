---
name: factor-research-leakage
description: Design, backtest, and audit quantitative alpha or risk factors using Qlib, vectorbt, LEAN, OpenBB, and pandas-ta with mandatory lookahead, survivorship, cutoff, and transaction/slippage/borrow cost verification. Use when researching signals, evaluating backtests, or checking factor pipelines for leakage.
---

# Factor Research with Leakage Checks

## Scope and Safety Invariants

- Research and offline backtesting only — never run `lean live`, connect broker APIs, or place orders (`trade`, `payment`, and `transfer` are permanently refused).
- Lock a point-in-time `asOf` cutoff before fetching any price, fundamental, or macro series. Any undated or post-cutoff observation must be dropped or refused (`CUTOFF_VIOLATION`).
- Never claim a backtest result without passing both `finance-backtest` and `data` verifiers on `ctx.verifiers`.

## Procedure

1. **Construct a survivorship-free point-in-time universe.**
   - Include every security active during `[periodStart, periodEnd]`, including tickers delisted, acquired, or bankrupt within the window.
   - Mark `pointInTimeUniverse: true` only when delisted histories are verified present.
2. **Align feature availability timestamps strictly before decision timestamps.**
   - Fundamental signals (XBRL, CN/HK financials, Tushare/Polygon filings) MUST use public `filingDate` / `announceDate`, never fiscal `periodEnd`.
   - Price and volume features (pandas-ta, vectorbt, Qlib expressions) must shift signals by at least one bar so `availableAt <= decisionAt`.
   - Fit scalers, cross-sectional winsorization thresholds, neutralizers, and ML models strictly on `train <= trainEnd < testStart` with purge/embargo gaps.
3. **Model realistic execution and financing costs.**
   - Include non-zero one-way commissions (`commissionBps`), market impact/slippage (`slippageBps`), and short borrow fees (`borrowFeeBps > 0` whenever any weight is negative).
   - Report both gross and net returns, annualized turnover, Sharpe, Sortino, Calmar, and maximum drawdown, and verify `netReturn < grossReturn` when turnover is positive.
4. **Run automated validity verification.**
   - Submit the backtest artifact to `ctx.verifiers.verify('finance-backtest', artifact)` and `ctx.verifiers.verify('data', toDataVerifierArtifact(artifact))`.
   - Resolve every `LOOKAHEAD_BIAS`, `TRAIN_TEST_LEAKAGE`, `CUTOFF_VIOLATION`, `SURVIVORSHIP_BIAS`, `MISSING_TRANSACTION_COSTS`, `MISSING_SLIPPAGE_COSTS`, `MISSING_BORROW_COSTS`, and `COST_ACCOUNTING_INCONSISTENT` finding before summarizing results.
5. **Record reproducibility tuple and disclosure.**
   - Log code hash, environment image digest, `pixi.toml` hash, random seed, dataset hashes, `asOf` cutoff, and non-advice disclaimer in `ctx.evidence`.
