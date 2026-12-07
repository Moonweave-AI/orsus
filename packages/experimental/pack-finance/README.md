---
description: "Finance pack: quant Python stack over /cache, read-only point-in-time market-data MCP server, load-time trading key refusal, never-class trade/payment/transfer guard, backtest validity verifier, skills, templates, and evaluation suite."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-pack-finance

English | [中文](README.zh.md)

## Summary

Domain pack `finance`: a read-only quantitative finance and equity research bundle combining a `pixi` quant stack (`numpy`, `pandas`, `scipy`, `statsmodels`, `scikit-learn`, Qlib, vectorbt, LEAN, OpenBB, pandas-ta) over `/cache`, a point-in-time `market-data` MCP server (`ctx.financeMarketData` and `./mcp`) enforcing `asOf` across SEC EDGAR, FRED, AKShare/Baostock, credential-gateway Tushare/Polygon/Databento, and CCXT public endpoints, load-time refusal of trading keys, a `never`-class `trade`/`payment`/`transfer` guard, a `finance-backtest` verifier, four Agent Skills, role/duty templates, and a deterministic evaluation suite.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Choose this pack for agents conducting fundamental equity research, earnings briefs, quantitative factor research, backtest validity auditing, or read-only portfolio risk reporting. Apply `cordis.patch.yml` to the agent's profile, mount the shared `/cache` volume, and list `@moonweaveai/cantilune-experimental-pack-finance/suite` in `@moonweaveai/cantilune-experimental-bench` `suites` to run its evaluation.

### Capability table

| Capability | Where | Status |
|---|---|---|
| Atoms, MCP server, and cutoff wiring | `cordis.patch.yml` | Mounts `evidence`, `verify`, `research-loop`, `pack-finance`, and `market-data` stdio MCP client |
| System tools and `/cache` layout | `image/Dockerfile` | `FROM ${PARENT_IMAGE}` with OpenBLAS, HDF5, ICU/OpenSSL, SQLite, build tools, and `/cache/{pixi,uv,qlib,openbb,lean,numba}` |
| Quantitative Python toolchain | `pixi.toml` | Declares `numpy`, `pandas`, `scipy`, `statsmodels`, `scikit-learn`, `pyqlib`, `vectorbt`, `lean`, `openbb`, `pandas-ta`, `akshare`, `baostock`, and `ccxt` over `/cache` |
| Read-only point-in-time market data & MCP server | `src/market-data/`, `src/mcp.ts` (`./mcp`, `./mcp-server`) | SEC EDGAR (search/filings/XBRL), FRED/ALFRED, AKShare/Baostock (CN A-shares & HK), credential-gateway Tushare/Polygon/Databento, and CCXT public endpoints only; every query enforces `asOf` |
| Trading and money-movement barrier | `src/safety/guard.ts` | Refuses exchange/broker trading keys at load (`FINANCE_TRADING_KEY_REFUSED`); enforces `never`-class `trade`, `payment`, `transfer` via `ctx.autonomy` and `tools/pre-execute` |
| Backtest validity & leakage checker | `src/backtest/validity.ts` | Checks lookahead bias, cutoff leakage, train/test leakage, survivorship bias, and transaction/slippage/borrow costs; registers `finance-backtest` on `ctx.verifiers` and bridges to `data` |
| Bundled Agent Skills | `skills/*/SKILL.md` | `company-teardown-filings`, `factor-research-leakage`, `portfolio-risk-report`, `earnings-brief` |
| Role & duty templates | `src/templates.ts` | Three research-only roles (`equity-analyst`, `quant-researcher`, `risk-analyst`) and three standing duties with zero trading or money movement |
| Evaluation suite | `eval/manifest.json`, `eval/tasks.json`, `src/suite.ts` | Synchronous loader (zero top-level `await`) with keyless grading for filing QA, backtest validity, PortBench pipelines, and cutoff leakage probes |

### Latest evaluation results

Deterministic fixture suite (`pack-finance` v1, 8 tasks across internal filing QA, backtest validity checklist, PortBench-style pipeline tasks, and cutoff leakage probes; thresholds `minPassRate: 0.85`, `maxCostUsd: 2`, estimated cost `1.20 USD`). Keyless unit, adapter, safety, verifier, MCP, and grader checks pass locally; live model campaign baseline not yet recorded.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`resolveFinanceConfig` validates every deployment field and runs `assertNoTradingKeys` before any service or tool registers, throwing `FINANCE_TRADING_KEY_REFUSED` whenever a configured key descriptor or process environment variable grants trading, withdrawal, transfer, margin, or unattested exchange/broker access. `MarketDataServiceImpl` composes five modular adapters over a rate-limited read-only `FinanceHttpClient`: SEC EDGAR (`filingDate <= asOf` and XBRL `filed <= asOf`), FRED/ALFRED (`realtime_start <= asOf` and `date <= asOf`), AKShare/Baostock (`tradeDate <= asOf` and `announceDate <= asOf`), credential-gateway Tushare/Polygon/Databento (failing loud with `FINANCE_CREDENTIAL_GATEWAY_REQUIRED` if unconfigured or given raw API keys), and CCXT public endpoints (refusing private endpoints with `FINANCE_CCXT_PRIVATE_ENDPOINT_REFUSED` and refusing historical live snapshots with `FINANCE_AS_OF_UNSUPPORTED`). `decideFinancePreExecute` hard-denies `trade`, `payment`, and `transfer` on `tools/pre-execute` alongside `ctx.autonomy` classification and sink-gate refusal. `checkBacktestValidity` backs the `finance-backtest` verifier and exports `toDataVerifierArtifact` for the built-in `data` verifier. `src/suite.ts` loads `eval/manifest.json` synchronously via `readFileSync` without top-level `await`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Writing a domain pack](../../../docs/cookbook/writing-a-domain-pack.md): the pack layout and how to extend a domain pack.
- [Bench runner subsystem](../../../docs/subsystems/bench.md): suites, thresholds, and the cost cap.
- [Evidence subsystem](../evidence/README.md): claim ledger, content-addressed sources, and exports.
- [Verify subsystem](../verify/README.md): `data` lookahead/survivorship rules and custom verifiers.

<a id="model-experience"></a>
## Model Experience

### finance pack

#### What the model sees

When mounted via `cordis.patch.yml`, the model receives the four bundled Agent Skills (`company-teardown-filings`, `factor-research-leakage`, `portfolio-risk-report`, `earnings-brief`), the `finance-backtest` verifier alongside `verify`'s `data` verifier, hard `tools/pre-execute` refusals for `trade`/`payment`/`transfer`, and—when `DSH_FINANCE_MCP_CONFIG` is configured—11 read-only point-in-time `market_data_*` MCP tools annotated as read-only with untrusted-data and non-advice warnings.

#### Token effect

The four skill summaries enter the skill catalog when `ctx.skills` is mounted; enabling the `market-data` MCP server adds 11 read-only tool schemas to the session tool catalog.

#### KV Cache effect

This package appends no per-turn system prompt text and mutates no prior Session messages, keeping existing prompt prefixes reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The image pin is a placeholder.** `eval/manifest.json` names `cantilune/pack-finance` with an all-zero digest until the image is built and its digest recorded.
- **No committed `pixi.lock`.** Run `pixi lock` inside the target Linux image builder before publishing pinned production environments.
- **Research only; trading and money movement are permanently excluded.** Exchange/broker trading keys are refused at load, and `trade`, `payment`, and `transfer` stay `never`-class.
- **Model training cutoff disclosure.** Point-in-time enforcement blocks post-cutoff tool data, but reports must still state `asOf` because model training data may contain later facts.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Optional paid providers (`tushare`, `polygon`, `databento`) route exclusively through the Host credential gateway (`credentialGatewayBaseUrl`) so API keys never enter agent environments.

</details>
