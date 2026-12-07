# Verifier registry

English | [中文](verify.zh.md)

The verifier subsystem (`ctx.verifiers`, provided by [`@moonweaveai/cantilune-experimental-verify`](../../packages/experimental/verify/README.md)) runs named checks on artifacts and records each verdict as an [evidence](evidence.md) claim with `verifier` set. The [research engines Agent Note](../../.agents/notes/proposed/feature/2026-12-03-research-engines-evidence-and-domain-packs.md) records the decision behind the registry.

<a id="registry-and-verdicts"></a>
## Registry and verdicts

`register(kind, verifier)` stores a `Verifier` (a Zod artifact schema and a `run` function) under a lowercase kebab-case kind and returns the disposer that removes it. `verify(kind, artifact, options)` rejects a retracted claim, validates the artifact against the schema, runs the verifier, and records the verdict. A `Verdict` has a `status` (`supported`, `contradicted`, or `unverified`), a `confidence` in `[0, 1]`, a list of `Finding`s, and optionally the checked subject. Deterministic verifiers report confidence 1.

<a id="recording-as-evidence-claims"></a>
## Recording as evidence claims

The verdict becomes one claim of kind `claimKind` (default `fact`) whose text is `options.claim`, created by `options.createdBy` in `options.session` at `options.seq`. A supported or contradicted verdict with a subject also records a `file` source (a relative label as locator, the SHA-256 of the subject, findings as excerpt) linked as `supports` or `contradicts`. Verifying the same statement again updates the stored claim through `setStatus`. A claim retracted before or during the run is never overwritten.

## Built-in verifiers

| Kind | Verdict |
|---|---|
| `executable` | `supported` when the exit code equals `expectExitCode`, otherwise `contradicted`; `unverified` on timeout. |
| `rubric` | A judge scores each criterion against anchored examples; the weighted score at or above `passScore` is `supported`. Missing, duplicate, or invented criteria and out-of-range scores raise `VERIFY_JUDGE_INVALID`. |
| `cross-model` | A judge on a different model answers `agree`, `disagree`, or `unsure`. The producing model in `options.producer` must differ, otherwise `VERIFY_SAME_MODEL`. |
| `formal` | Lean 4 with Mathlib, Z3, or SymPy; `unverified` when the prover is inconclusive. |
| `data` | Schema, units, lookahead, and survivorship checks on JSON or JSON Lines rows. |
| `latex-claim-consistency` | Parses the manuscript with unified-latex and reports literal numbers in tables or headline environments that no generated macro produced, and macros whose claim is missing, retracted, contradicted, or unverified. |
| `latex-compile-log` | Parses `.log` and `.blg` for undefined references and citations, missing glyphs, overfull boxes above `overfullBoundPt`, errors, page count, and style files. |

## Environment ports

Verifiers reach the environment through three same-process ports built on `ctx.subprocess`, `ctx.fs`, and `ctx.subagents`, looked up at call time. Programs are resolved and started without a shell, output keeps its tail, and a timeout terminates the managed process scope. Judges run as child Sessions of the parent Agent on the configured model, so the prompt and answer are in the Session log. A missing service fails only the verifiers that need it with `VERIFY_SERVICE_UNAVAILABLE`.

## Error codes

Failures raise `VerifyError` (subclass of `HarnessError`) with `VERIFY_KIND_UNKNOWN`, `VERIFY_KIND_REGISTERED`, `VERIFY_ARTIFACT_INVALID`, `VERIFY_OPTIONS_INVALID`, `VERIFY_TOOL_UNAVAILABLE`, `VERIFY_TOOL_OUTPUT`, `VERIFY_MODEL_NOT_CONFIGURED`, `VERIFY_SAME_MODEL`, `VERIFY_JUDGE_FAILED`, `VERIFY_JUDGE_INVALID`, `VERIFY_FILE_UNREADABLE`, `VERIFY_SERVICE_UNAVAILABLE`, `VERIFY_CLAIM_RETRACTED`, `VERIFY_ABORTED`, or `VERIFY_CLOSED`. Messages name fields and kinds and never carry artifact values, Host paths, or credentials.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [ClaimId](evidence.md#records-and-storage-domain) · [Verifier](verify.md#registry-and-verdicts) · [VerifyOptions](verify.md#recording-as-evidence-claims) · [VerifyResult](verify.md#registry-and-verdicts)

Source: [`packages/experimental/verify/src/types.ts`](../../packages/experimental/verify/src/types.ts)
<!-- END GENERATED cordis-surface -->
