# 验证器注册表

[English](verify.md) | 中文

验证器子系统（`ctx.verifiers`，由 [`@moonweaveai/cantilune-experimental-verify`](../../packages/experimental/verify/README.zh.md) 提供）对产物运行具名检查，并把每个结论记录为设置了 `verifier` 的[证据](evidence.zh.md)主张。[研究引擎 Agent Note](../../.agents/notes/proposed/feature/2026-12-03-research-engines-evidence-and-domain-packs.zh.md)记录了该注册表背后的决策。

<a id="registry-and-verdicts"></a>
## 注册表与结论

`register(kind, verifier)` 把 `Verifier`（一个 Zod 产物模式和一个 `run` 函数）存放在小写 kebab-case 类型下，并返回移除它的释放函数。`verify(kind, artifact, options)` 拒绝已撤回的主张，按模式校验产物，运行验证器并记录结论。`Verdict` 包含 `status`（`supported`、`contradicted` 或 `unverified`）、`[0, 1]` 内的 `confidence`、`Finding` 列表，以及可选的被检对象。确定性验证器报告置信度 1。

<a id="recording-as-evidence-claims"></a>
## 记录为证据主张

结论成为一条类型为 `claimKind`（默认 `fact`）的主张，文本为 `options.claim`，由 `options.createdBy` 在 `options.session` 的 `options.seq` 处创建。带有被检对象的 supported 或 contradicted 结论还会记录一个 `file` 来源（相对标签作定位符、被检对象的 SHA-256、发现作摘录），并以 `supports` 或 `contradicts` 关联。再次验证同一陈述会通过 `setStatus` 更新已存储的主张。在运行之前或运行期间被撤回的主张永远不会被覆盖。

## 内置验证器

| 类型 | 结论 |
|---|---|
| `executable` | 退出码等于 `expectExitCode` 时为 `supported`，否则为 `contradicted`；超时为 `unverified`。 |
| `rubric` | 评审者依据锚定示例为每个标准打分；加权得分达到或超过 `passScore` 为 `supported`。标准缺失、重复、虚构或分数越界会抛出 `VERIFY_JUDGE_INVALID`。 |
| `cross-model` | 不同模型上的评审者回答 `agree`、`disagree` 或 `unsure`。`options.producer` 中的产出模型必须不同，否则为 `VERIFY_SAME_MODEL`。 |
| `formal` | Lean 4 与 Mathlib、Z3 或 SymPy；证明器无法判定时为 `unverified`。 |
| `data` | 对 JSON 或 JSON Lines 行做模式、单位、前视偏差与幸存者偏差检查。 |
| `latex-claim-consistency` | 用 unified-latex 解析稿件，报告表格或核心主张环境中并非由生成宏产生的字面数字，以及主张缺失、已撤回、已被反驳或未验证的宏。 |
| `latex-compile-log` | 解析 `.log` 与 `.blg`：未定义的引用与文献、缺失字形、超过 `overfullBoundPt` 的 overfull 盒子、错误、页数与样式文件。 |

## 环境端口

验证器通过基于 `ctx.subprocess`、`ctx.fs` 与 `ctx.subagents` 的三个同进程端口访问环境，服务在调用时查找。程序不经 shell 解析并启动，输出只保留尾部，超时会终止受管进程范围。评审者作为父 Agent 的子会话在配置的模型上运行，因此提示与回答都在会话日志中。缺少服务只会使需要它的验证器以 `VERIFY_SERVICE_UNAVAILABLE` 失败。

## 错误码

失败会抛出 `VerifyError`（`HarnessError` 的子类），错误码为 `VERIFY_KIND_UNKNOWN`、`VERIFY_KIND_REGISTERED`、`VERIFY_ARTIFACT_INVALID`、`VERIFY_OPTIONS_INVALID`、`VERIFY_TOOL_UNAVAILABLE`、`VERIFY_TOOL_OUTPUT`、`VERIFY_MODEL_NOT_CONFIGURED`、`VERIFY_SAME_MODEL`、`VERIFY_JUDGE_FAILED`、`VERIFY_JUDGE_INVALID`、`VERIFY_FILE_UNREADABLE`、`VERIFY_SERVICE_UNAVAILABLE`、`VERIFY_CLAIM_RETRACTED`、`VERIFY_ABORTED` 或 `VERIFY_CLOSED`。消息只指明字段与类型，不包含产物值、主机路径或凭据。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxevolve--evolveservice"></a>

### `ctx.evolve` — `EvolveService`

The `ctx.evolve` evolution engine service.

```ts cordis-catalog
/**
 * Run evaluator-guided evolution over a seed candidate in the environment, persisting the
 * diversity-aware population store and recording lineage and improvement verdicts in `ctx.evidence`.
 * @param request - objective, target path, evaluator spec, evidence context, and optional overrides.
 * @returns final evolution result with seed, best candidate, lineage, elites, and verdict claim id.
 * @throws EvolveError on invalid options, unavailable environment services/tools, corrupt store, abort, or disposal.
 */
run(request: EvolveRunRequest): Promise<EvolveResult>

/**
 * Run the deterministic correctness and performance measurement harness once in the environment.
 * @param evaluator - correctness and benchmark commands.
 * @param options - environment working directory and optional cancellation signal.
 * @returns structured measurement report including stability findings.
 * @throws EvolveError on invalid spec, missing tools, unparseable perf/RSS telemetry, abort, or disposal.
 */
measure(evaluator: EvaluatorSpec, options: MeasureOptions): Promise<MeasurementReport>

/**
 * Load the persisted population store snapshot from the environment, or return `undefined` when none exists yet.
 * @param cwd - working directory inside the environment.
 * @param signal - optional cancellation signal.
 * @returns validated population snapshot, or `undefined` when absent.
 * @throws EvolveError `EVOLVE_STORE_CORRUPT`, `EVOLVE_STORE_IO`, `EVOLVE_ABORTED`, or `EVOLVE_CLOSED`.
 */
loadPopulation(cwd: string, signal?: AbortSignal): Promise<PopulationSnapshot | undefined>
```

Source: [`packages/experimental/evolve/src/types.ts`](../../packages/experimental/evolve/src/types.ts)

<a id="ctxverifiers--verifierservice"></a>

### `ctx.verifiers` — `VerifierService`

The `ctx.verifiers` registry.

```ts cordis-catalog
/**
 * Register a verifier under a kind.
 * @param kind - lowercase kebab-case name, unique in the registry.
 * @param verifier - artifact schema and check.
 * @returns a disposer that removes the registration.
 * @throws VerifyError `VERIFY_KIND_REGISTERED` when the kind is taken or malformed.
 */
register<A>(kind: string, verifier: Verifier<A>): () => void

/**
 * List registered kinds.
 * @returns kinds in registration order.
 */
kinds(): readonly string[]

/**
 * Verify an artifact and record the verdict as an evidence claim with `verifier` set to `kind`.
 * @param kind - registered verifier kind.
 * @param artifact - artifact in the verifier's JSON form.
 * @param options - claim text, recording principal, producing event, and environment directory.
 * @returns the claim that records the verdict.
 * @throws VerifyError for unknown kinds, invalid artifacts or options, an unavailable tool or model, a retracted claim,
 * abort, or disposal.
 */
verify(kind: string, artifact: unknown, options: VerifyOptions): Promise<ClaimId>

/**
 * Verify like {@link verify} and also return the verdict details.
 * @param kind - registered verifier kind.
 * @param artifact - artifact in the verifier's JSON form.
 * @param options - claim text, recording principal, producing event, and environment directory.
 * @returns claim id, status, confidence, and findings.
 * @throws VerifyError as {@link verify}.
 */
verifyDetailed(kind: string, artifact: unknown, options: VerifyOptions): Promise<VerifyResult>
```

Types: [ClaimId](evidence.zh.md#records-and-storage-domain) · [Verifier](verify.zh.md#registry-and-verdicts) · [VerifyOptions](verify.zh.md#recording-as-evidence-claims) · [VerifyResult](verify.zh.md#registry-and-verdicts)

Source: [`packages/experimental/verify/src/types.ts`](../../packages/experimental/verify/src/types.ts)
<!-- END GENERATED cordis-surface -->
