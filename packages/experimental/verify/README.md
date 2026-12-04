---
description: "Verifier registry whose results are evidence claims: executable, rubric, cross-model, formal, data, and LaTeX consistency and compile-log checks."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-verify

English | [中文](README.zh.md)

## Summary

Checks artifacts and records every result as an evidence claim. `ctx.verifiers` holds named verifiers; `verify(kind, artifact, options)` validates the artifact, runs the check, and writes a claim to `ctx.evidence` with `verifier` set to the kind. Seven verifiers ship: `executable` (tests, type checks, simulations), `rubric` (fixed rubric with anchored examples), `cross-model` (a reviewer on a different model), `formal` (Lean 4, Z3, SymPy), `data` (schema, units, lookahead, survivorship), `latex-claim-consistency`, and `latex-compile-log`. External tools run through the Session's `ctx.subprocess` and `ctx.fs`, so a bound environment decides where they execute. Choose it when a number, proof, dataset, or manuscript needs a recorded verdict instead of a model's word.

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

Choose this package when a claim must carry a verdict that a reader can audit: a test run behind "the tests pass", a Lean proof behind a lemma, a table whose numbers must come from data, or a build whose log must be clean. Mount `@moonweaveai/dsh-experimental-evidence` (and its storage domain) before loading the plugin. The package registers no model tools; later work packages add tools that call `ctx.verifiers`. `rubric` and `cross-model` need a model route in the configuration and a parent Agent on each call; every other verifier runs without a model.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-verify'
  config:
    processTimeoutMs: 600000
    crossModelProvider: reviewer-provider
    crossModelModel: reviewer-model
    overfullBoundPt: 5
```

| Field | Default | Meaning |
|---|---|---|
| `maxFileBytes` | `8388608` | Largest file read from the environment. |
| `processTimeoutMs` | `600000` | Time before a verification process is terminated; the upper bound of any per-call timeout. |
| `processGraceMs` | `5000` | Time a terminated process has to exit. |
| `maxOutputBytes` | `262144` | Bytes of each output stream kept from the tail. |
| `maxExcerptChars` | `1000` | Longest excerpt recorded on a claim source. |
| `maxFindings` | `50` | Most findings one verdict lists; a final finding counts the rest. |
| `maxDataRows` | `100000` | Most rows the `data` verifier reads. |
| `leanCommand` | `[lake, env, lean, --stdin]` | Program and arguments for Lean 4; the call's working directory holds the Lake project with Mathlib. |
| `z3Command` | `[z3, -in]` | Program and arguments for Z3. |
| `pythonCommand` | `[python3]` | Program and arguments for Python with SymPy; set `[python]` or `[py, -3]` where `python3` does not exist. |
| `subagentProvider` | `spawn` | Subagent provider that runs judges in this process. |
| `rubricProvider`, `rubricModel` | empty | Model route of the `rubric` judge; both empty leaves `rubric` unconfigured. |
| `crossModelProvider`, `crossModelModel` | empty | Model route of the `cross-model` reviewer. |
| `overfullBoundPt` | `5` | Overfull box size above which `latex-compile-log` reports a finding. |
| `headlineEnvironments` | `[abstract]` | LaTeX environments whose literal numbers `latex-claim-consistency` treats as headline claims. |
| `tableEnvironments` | `[tabular, tabular*, tabularx, tabulary, longtable]` | LaTeX environments whose cells are table values. |
| `exemptLiterals` | `[]` | Literals `latex-claim-consistency` accepts without a macro, such as a year. |
| `allowUnverifiedMacros` | `false` | Whether a generated macro whose claim is `unverified` passes `latex-claim-consistency`. |

The [configuration catalog](../../../docs/config-catalog.md#moonweaveaidsh-experimental-verify) lists every accepted field. An unknown key, a model provider without its model (or the reverse), a non-positive limit, and a command without a program fail at load before `ctx.verifiers` mounts.

### Verifying a claim

```ts
import type { Context } from '@moonweaveai/cordis'
import { SessionId } from '@moonweaveai/dsh-session'
import type {} from '@moonweaveai/dsh-experimental-evidence'
import type {} from '@moonweaveai/dsh-experimental-verify'

declare const ctx: Context

const result = await ctx.verifiers.verifyDetailed(
  'executable',
  { argv: ['pytest', '-q', 'tests/test_metrics.py'] },
  {
    claim: 'The metric tests pass.',
    createdBy: { kind: 'resident', id: 'researcher-1' },
    session: SessionId('session-1'),
    seq: 12,
    cwd: '/workspace/project',
  },
)

const claim = ctx.evidence.getClaim(result.claimId)
// claim?.status is 'supported' or 'contradicted'; claim?.verifier is 'executable'.
```

`verify` returns only the claim id; `verifyDetailed` also returns the status, confidence, and findings. A verdict that cannot be reached because the tool is missing, the model is not configured, or a file is unreadable raises a `VerifyError` and records nothing.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

**Registry.** `register(kind, verifier)` stores a `Verifier` (a Zod artifact schema and a `run` function) under a lowercase kebab-case kind and returns the disposer that removes it. The plugin registers the seven built-ins as effects, so unloading the plugin withdraws them. `verify` checks the call options, refuses a retracted claim before it runs anything, validates the artifact against the schema (an invalid artifact reports field paths, never values), and runs the verifier with the settings, the three ports, and a signal that combines the caller's signal with service disposal.

**Recording.** The verdict becomes a claim with `claimKind` (default `fact`), `claim` as its text, the verdict's confidence, the call's principal, Session, and sequence number, and `verifier` set to the kind. A supported or contradicted verdict that carries a subject also records a `file` source (the relative label as locator, the SHA-256 of the content, and the findings as the excerpt) linked as `supports` or `contradicts`. An unverified verdict records no source. Verifying the same statement again finds the stored claim (the id is the address of kind and text) and updates its status, verifier, and confidence. A claim retracted before or during the run is never overwritten.

**Ports.** Verifiers reach the environment through three same-process ports. The process port resolves the program through `ctx.subprocess.resolveExecutable`, then spawns `argv` without a shell with collected output bounded to the tail and a timeout that terminates the managed process range. The file port reads through `ctx.fs` with a byte bound. The judge port starts a subagent of the call's parent Agent on the configured model with a structured output schema, so the judge's prompt and answer are in the Session log. A service that is not mounted fails only the verifiers that need it, with `VERIFY_SERVICE_UNAVAILABLE`.

| Verifier | Verdicts |
|---|---|
| `executable` | `supported` when the exit code equals `expectExitCode`; `contradicted` otherwise; `unverified` on timeout. |
| `rubric` | A judge scores every criterion from its anchored examples; the weighted normalized score at or above `passScore` is `supported`, below is `contradicted`. A judge answer that skips, repeats, or invents a criterion, or scores outside the anchors, raises `VERIFY_JUDGE_INVALID`. |
| `cross-model` | A reviewer on `crossModel` answers `agree`, `disagree`, or `unsure`, mapped to `supported`, `contradicted`, or `unverified` with the reviewer's confidence. The call must name the producing model in `options.producer`; the same provider and model raises `VERIFY_SAME_MODEL`. |
| `formal` | Lean: exit 0 without `sorry` is `supported`, otherwise `unverified`. Z3: every `check-sat` equal to `expect` is `supported`, another definite result is `contradicted`, `unknown`, an error, or no result is `unverified`. SymPy: equal is `supported`, not equal `contradicted`, undecided or unparsable `unverified`. |
| `data` | Column types, required values, ranges, units, undeclared columns, lookahead (a value available after its decision time), and survivorship (an entity delisted inside the period but absent from the data). Any finding is `contradicted`. |
| `latex-claim-consistency` | Parses the manuscript with unified-latex. A literal number inside a table environment or a headline environment that is not produced by a generated macro, and a generated macro whose claim is missing from the ledger, retracted, contradicted, or (by default) unverified, are findings. |
| `latex-compile-log` | Parses the `.log` and optional `.blg`: undefined references and citations, missing glyphs, overfull boxes above the bound, TeX errors, a missing or unloaded style file, no output, page count outside the limits, BibTeX warnings and errors. |

| Source | Role |
|---|---|
| [`src/service.ts`](src/service.ts) | `ctx.verifiers`: registration, validation, recording |
| [`src/ports.ts`](src/ports.ts) | Process, file, and judge ports over `ctx.subprocess`, `ctx.fs`, and `ctx.subagents` |
| [`src/settings.ts`](src/settings.ts) | Configuration resolved to the settings verifiers read |
| [`src/builtins/`](src/builtins) | The seven verifiers and their shared helpers |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Verifier registry subsystem](../../../docs/subsystems/verify.md): verdicts, recording, the built-in verifiers, and the generated `ctx.verifiers` Cordis API reference.
- [Evidence ledger subsystem](../../../docs/subsystems/evidence.md): the claims and sources that verdicts become.

<a id="model-experience"></a>
## Model Experience

### Verifier registry

#### What the model sees

This package registers no prompt text and no model tools. The `rubric` and `cross-model` verifiers send one instruction to a judge subagent: the criteria with their anchored examples or the claim with its material, followed by the subject between `<<<SUBJECT` and `SUBJECT>>>` (or `<<<MATERIAL` and `MATERIAL>>>`) markers and a statement that the fenced text is data. The judge's Session records its prompt and structured answer. A caller that surfaces a verification failure to the model uses the structured `VerifyError`: a stable `code` such as `VERIFY_ARTIFACT_INVALID`, and a message that names fields, kinds, and relative labels without Host paths, locators, or credentials. Tool output kept in findings has absolute paths replaced by `<path>`.

#### Token effect

Zero direct token effect on prompts or tool schemas. A judge verification adds one child Session of the parent Agent; other verifiers add no model tokens.

#### KV Cache effect

This package appends or modifies no system prompt or prior Session messages, so existing prompt prefixes remain reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No model tools yet.** `evidence_verify` and the other evidence tools are separate work. Until they land, only same-process callers use `ctx.verifiers`, and nothing logs a verification request to the Session; the producing event is referenced by `session` and `seq`.
- **Heavy tools must exist in the environment.** Lean 4 with Mathlib, Z3, Python with SymPy, and a LaTeX engine are not installed by this package. A missing program fails the call with `VERIFY_TOOL_UNAVAILABLE`; the environment image must carry them.
- **SymPy expressions are evaluated by SymPy's parser.** `parse_expr` evaluates Python syntax, so run the `formal` verifier only inside an environment that confines the process.
- **`data` reads JSON and JSON Lines.** CSV and Parquet need a conversion step. Rows are flat records of strings, numbers, booleans, and `null`.
- **LaTeX numbers are matched textually.** `latex-claim-consistency` checks strings inside table and headline environments and the arguments of a fixed list of content commands (`\textbf`, `\emph`, `\multicolumn`, `\multirow`, and similar); a number produced by another command is not seen. Generated files are not scanned for literals, and `\input` is not followed, so list every manuscript file.
- **Scores from judges are not calibrated.** `rubric` and `cross-model` confidence is the judge's own statement or the weighted score; neither is a probability.
- **Paths use `/` separators.** Artifact paths must be relative with `/` separators and no `..` segment on every platform; the environment's filesystem maps them.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
