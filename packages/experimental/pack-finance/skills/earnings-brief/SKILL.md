---
name: earnings-brief
description: Compile a concise, evidence-backed earnings brief from point-in-time primary filings (10-Q, 10-K, 8-K, XBRL, or CN/HK announcements) with YoY/QoQ variance bridges, cash flow quality, guidance shifts, and risk highlights. Use when summarizing a quarterly or annual earnings release.
---

# Earnings Brief

## Scope and Safety Invariants

- Analytical summary only — never generate buy/sell/hold trade recommendations or invoke order/payment/transfer tools.
- Enforce `asOf` (`YYYY-MM-DD`) on every SEC EDGAR, CN/HK, or gateway financial query. Drop any filing or announcement released after `asOf` and disclose the cutoff explicitly.

## Procedure

1. **Retrieve primary release and prior comparison periods.**
   - Query `market_data_sec_filings` (10-Q, 10-K, 8-K Item 2.02) and `market_data_sec_xbrl` (or `market_data_cn_hk_financials` / `market_data_gateway_financials`) with `asOf`.
   - Confirm each number's public `filedDate` or `announceDate` is `<= asOf`.
2. **Build headline variance table.**
   - Compare reported period vs prior-year period (YoY) and sequential quarter (QoQ) for Revenue, Gross Margin, Operating Margin, Net Income, Diluted EPS, and Free Cash Flow.
   - Note GAAP vs non-GAAP adjustments explicitly and separate recurring operating drivers from one-time items.
3. **Inspect cash conversion, balance sheet changes, and guidance.**
   - Track receivables, inventory, deferred revenue, capex intensity, share count dilution, and liquidity changes.
   - Extract management guidance ranges and material risk factor updates from primary filing text via `market_data_sec_search` (`asOf`), quoting exact filing accession numbers and dates.
4. **Publish evidence-backed brief.**
   - Link every headline figure to its SHA-256 evidence descriptor in `ctx.evidence`.
   - Conclude with open analytical questions for follow-up research, the explicit `asOf` cutoff date, and a note that model training data may contain post-cutoff information.
