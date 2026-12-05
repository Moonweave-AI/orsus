---
name: company-teardown-filings
description: Produce an evidence-linked fundamental company teardown from primary SEC EDGAR (10-K, 10-Q, 8-K, XBRL) or China A-share and Hong Kong disclosures under strict point-in-time asOf cutoffs. Use when analyzing a public issuer's business model, financials, balance sheet, cash flows, and risk factors.
---

# Company Teardown from Filings

## Scope and Safety Invariants

- Research and analysis only — never recommend or execute trades, orders, payments, or transfers (`trade`, `payment`, and `transfer` are permanently `never`-class).
- Every market-data and filing query MUST pass an explicit `asOf` (`YYYY-MM-DD`) cutoff. Never use filings, restated XBRL facts, or disclosures whose public filing/announcement date exceeds `asOf`.
- State the `asOf` cutoff explicitly at the top of the report and note that model training data may still contain later facts.

## Procedure

1. **Resolve issuer identity and cutoff.**
   - Obtain the issuer's 10-digit SEC CIK (for US filers) or exchange code (`600519.SH`, `000001.SZ`, `0700.HK` for CN/HK filers) and lock the `asOf` date.
   - Pull primary submissions via `market_data_sec_filings` or `market_data_cn_hk_financials` with `asOf`.
2. **Extract point-in-time XBRL and financial statements.**
   - Query `market_data_sec_xbrl` for revenue, gross profit, operating income, net income, diluted EPS, operating cash flow, capital expenditures, cash, and total debt.
   - Verify each fact's `filedDate <= asOf`. Flag any restatements by comparing originally reported vs subsequently filed figures only up to `asOf`.
   - Record every source SHA-256 hash and locator in `ctx.evidence` before citing numbers.
3. **Reconcile quality of earnings and balance sheet.**
   - Compute free cash flow (`CFO - CapEx`), cash conversion (`FCF / Net Income`), net debt (`Total Debt - Cash & Equivalents`), interest coverage, and working capital trends from verified numbers only.
   - Use `market_data_sec_search` with `asOf` to inspect footnotes on revenue recognition, segment concentration, off-balance-sheet commitments, debt maturities, and legal contingencies.
4. **Add macroeconomic context (optional).**
   - Query `market_data_fred_series` (ALFRED vintage `asOf`) for relevant rates, inflation, or industry series.
5. **Deliver structured teardown.**
   - Include: Executive Summary, Business & Segment Breakdown, Financial Bridge (with filing accession numbers and `filedDate`), Cash Flow & Capital Allocation, Balance Sheet & Liquidity, Key Risks & Red Flags, Evidence Ledger Table, and explicit `asOf` + non-advice disclosure.
