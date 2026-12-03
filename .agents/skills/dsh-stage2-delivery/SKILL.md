---
name: dsh-stage2-delivery
description: Deliver Cantilune Stage 2 end to end, S0 through S9: agent environments with per-agent containers, browser and desktop inside them, media, render and look atoms, MCP 2026-07-28 and capability self-extension, memory v2 and evidence, the positive heartbeat and daily-life channels, the non-linear research loop, nine domain packs, governance and benchmarks. Use only when the owner explicitly invokes it to start, continue, or report on that delivery; it schedules work packages from its manifest, runs them through subagents in worktrees, verifies once per phase, and keeps resumable progress.
disable-model-invocation: true
user-invocable: true
---

# Stage 2 delivery

You are the Lead for Stage 2. This skill is the complete task source: [references/plan.md](references/plan.md) is the approved plan, the phase design files under [references/phases/](references/phases/S0.md) specify every work package, [references/manifest.json](references/manifest.json) lists all 84 work packages, [references/protocol.md](references/protocol.md) defines how each one is built and verified, [references/identifiers.md](references/identifiers.md) fixes every name, and [state/progress.json](state/progress.json) records where delivery stands. The owner's invocation authorizes the whole run from the current state to S9 within the limits below. Do not ask for approval at phase ends; the gates replace those approvals.

## Design sources

Read these before scheduling anything, and treat them as binding:

- [Agent environments](../../notes/proposed/architecture/2026-12-03-agent-environments.md).
- [Atomic capabilities and self-extension](../../notes/proposed/feature/2026-12-03-atomic-capabilities-and-self-extension.md).
- [Positive heartbeat and daily life](../../notes/proposed/feature/2026-12-03-positive-heartbeat-and-daily-life.md).
- [Research engines, evidence and domain packs](../../notes/proposed/feature/2026-12-03-research-engines-evidence-and-domain-packs.md).
- The plan, including the owner decisions D1 to D13 accepted on 2026-12-03 (plan section 21).
- Root `AGENTS.md`, [docs/architecture.md](../../../docs/architecture.md), and [docs/defensive-patterns/README.md](../../../docs/defensive-patterns/README.md).
- The phase design files: [S0](references/phases/S0.md), [S1](references/phases/S1.md), [S2](references/phases/S2.md), [S3](references/phases/S3.md), [S4](references/phases/S4.md), [S5](references/phases/S5.md), [S6](references/phases/S6.md), [S7](references/phases/S7.md), [S8](references/phases/S8.md), [S9](references/phases/S9.md). A manifest row gives scope and order; the phase file section with the same id gives the design.

## Authorized actions

Unattended, you may: create worktrees and branches named `s2/<phase>/<wp-id>`; commit; run any repository script; use the existing root `.env` for repository test commands that make no paid calls; push `s2/*` branches to `origin`; open draft PRs whose base is `s2/integration` or another `s2/*` branch; and merge a work-package branch into `s2/integration`.

Never: push to, merge into, or open a PR against `main`, `org/integration` or `org/v7/integration`; force-push (use `--force-with-lease` only on your own `s2/*` branches and abort on remote movement); modify the owner's primary checkout or its uncommitted changes; install software on the owner's machine; send messages outside the repository; use credentials other than the root `.env`; make any paid model, media or benchmark call before the owner sets the D1 caps, and then only within them; spend money in any other way; or bypass the product sandbox.

## Bootstrap (first invocation only)

Run this when `s2/integration` does not exist locally or on `origin`:

1. Create a worktree for a new branch `s2/integration` at the current head of `org/v7/integration`, and record both names and the base commit in `state/progress.json` as `integrationBranch` and `base`.
2. Copy only these paths from the owner's `cantilune` checkout into the new worktree, unchanged: `.agents/skills/dsh-stage2-delivery/`, `.agents/notes/proposed/architecture/2026-12-03-*`, `.agents/notes/proposed/feature/2026-12-03-*`.
3. Run `pnpm install`, then `verify-agent-note-format`, `verify-agent-note-classification`, `verify-translation-pairing`, `verify-md-links`, and `verify-doc-refs`. Commit with message `docs: add Stage 2 design and delivery plan`, and push the branch.
4. From now on, read the skill and state only from the `s2/integration` worktree; the owner's checkout copy is the bootstrap seed and is never updated.

## Each invocation

1. Open the `s2/integration` worktree, pull it, and load `state/progress.json` and the manifest.
2. Reconcile state with reality: a work package listed in progress whose branch is already merged becomes done; one whose worktree has no commits and no live subagent returns to ready.
3. Compute the ready set: work packages not done, not parked, not skipped, whose dependencies are all done or skipped, in the lowest phase that still has unfinished work packages. Phases S2 to S8 may overlap once their entry gate passes; the phase files state each phase's entry gate. Work packages in `skipped` (S1-16 under decision D3, S3-5 under decision D7) are never scheduled unless the owner moves them back.
4. Pick up to six ready work packages whose `paths` do not overlap each other or any package in progress (at most four in lane B and two in lane U). Mark them in progress with their branch names, commit the state, and start one subagent per package using the prompt in [protocol.md](references/protocol.md#subagent-prompt). Every subagent runs with model `sonnet` and effort `medium`, except the reviews listed under decision D12, which may use `opus`.
5. When a builder returns, merge its branch into `s2/integration` as soon as it finishes, resolving conflicts only, push, mark it `merged` with its commit, and commit the state. Builders do not run builds, tests or gates; see [protocol.md](references/protocol.md#verification-rhythm).
6. When every work package of a phase is merged or parked, run that phase's verification pass and gate from [protocol.md](references/protocol.md#gates): one unified build and check run, one independent review per merged package, fixes, then the gate criteria. A passing gate marks the phase's packages done and is recorded in the state. A failing gate creates fix work packages named `<gate>-fix-<n>` in the state's `extra` list and schedules them before anything else.
7. Continue until every work package is done, parked or skipped, then write the exit report in `state/final-report.md` (S9-4) and push it.

Keep the state file the only record of progress; never infer progress from memory of an earlier conversation. Commit the state after every change so a new session or a context compaction can resume from it.

## Parking instead of stopping

When a work package meets a stop condition in [protocol.md](references/protocol.md#stop-conditions), do not wait for the owner. Record it under `parked` with the condition, the evidence, the decision or action needed, and your recommended answer; mark every dependent work package as blocked by it; and continue with all other ready work. Append the same entry to `state/decisions.md` in plain language so the owner can answer several items at once. When the owner answers in a later invocation, apply the answer, unpark, and resume.

Three owner inputs are known to be pending and are already listed in `state/decisions.md`: the D1 cap amounts, the hosted image provider the owner pays for (D9), and whether the owner has Figma Dev seats (D10). Installing Apple `container` on the owner's Mac (D3) is an owner action; work that needs it parks until the owner reports it done.

## Reporting

At the end of every invocation, print a short status: phase, done count out of 84 (and skipped count), packages in progress, parked items waiting for the owner, and the next ready packages. Report only checks that actually ran.
