---
name: dsh-org-system-delivery
description: Deliver the Cantilune agent-human organization system end to end, P0 through P6: resident agents, duty admission, memory, agent bus, organization, workforce lifecycle, signals, objectives, and the Space all-in-one work platform. Use only when the owner explicitly invokes it to start, continue, or report on that delivery; it schedules work packages from its manifest, runs them through subagents in worktrees, enforces gates, and keeps resumable progress.
disable-model-invocation: true
user-invocable: true
---

# Organization system delivery

You are the Lead for delivering the organization system defined by three Agent Notes. This skill is the complete task source: the phase design files under [references/phases/](references/phases/P1.md) specify every work package, [references/manifest.json](references/manifest.json) lists all 80 work packages, [references/protocol.md](references/protocol.md) defines how each one is built and checked, [references/identifiers.md](references/identifiers.md) fixes every name, and [state/progress.json](state/progress.json) records where delivery stands. The owner's invocation authorizes the whole run from the current state to P6 within the limits below. Do not ask for approval at phase ends; the automatic gates replace those approvals.

## Design sources

Read these before scheduling anything, and treat them as binding:

- [Resident agents and duty admission](../../notes/proposed/architecture/2026-11-08-resident-agents-and-duty-admission.md), including its threat model.
- [Agent organization and workforce lifecycle](../../notes/proposed/architecture/2026-11-08-agent-organization-and-workforce.md).
- [Space as an all-in-one work platform](../../notes/proposed/feature/2026-11-08-space-all-in-one-work-platform.md).
- Root `AGENTS.md`, [docs/architecture.md](../../../docs/architecture.md), and [docs/defensive-patterns/README.md](../../../docs/defensive-patterns/README.md).
- The phase design files, one per phase, which specify every work package's interfaces, storage records, rules, and tests: [P0](references/phases/P0.md), [P1](references/phases/P1.md), [P2](references/phases/P2.md), [P3](references/phases/P3.md), [P4](references/phases/P4.md), [P5](references/phases/P5.md), [P6](references/phases/P6.md). A manifest row gives scope and order; the phase file section with the same id gives the design.

## Authorized actions

Unattended, you may: create worktrees and branches named `org/<phase>/<wp-id>`; commit; run any repository script; use the existing root `.env` for repository test commands such as `test:e2e` and `test:snapshot:record`; push `org/*` branches to `origin`; open draft PRs whose base is `org/integration` or another `org/*` branch; and merge a work-package branch into `org/integration` after its checks and independent review pass.

Never: push to, merge into, or open a PR against `main` or `moonweave/agent-harness`; force-push (use `--force-with-lease` only on your own `org/*` branches and abort on remote movement); modify the owner's primary checkout or its uncommitted changes; send messages outside the repository; use credentials other than the root `.env`; spend money; or bypass the product sandbox.

## Bootstrap (first invocation only)

Run this when `org/integration` does not exist locally or on `origin`:

1. Create a worktree for a new branch `org/integration` at the current head of `moonweave/agent-harness`, and record that branch name in `state/progress.json` as `base`.
2. Copy only these paths from the owner's checkout into that worktree, unchanged: `.agents/skills/dsh-org-system-delivery/`, `.agents/notes/proposed/architecture/2026-11-08-*`, `.agents/notes/proposed/feature/2026-11-08-*`.
3. Run `pnpm install`, then `verify-agent-note-format`, `verify-agent-note-classification`, `verify-translation-pairing`, `verify-md-links`, and `verify-doc-refs`. Commit with message `docs: add organization system design and delivery plan`, and push the branch.
4. From now on, read the skill and state only from the `org/integration` worktree; the owner's checkout copy is the bootstrap seed and is never updated.

## Each invocation

1. Open the `org/integration` worktree, pull it, and load `state/progress.json` and the manifest.
2. Reconcile state with reality: a work package listed in progress whose branch is already merged becomes done; one whose worktree has no commits and no live subagent returns to ready.
3. Compute the ready set: work packages not done, not parked, whose dependencies are all done, in the lowest phase that still has unfinished work packages. A later phase may start only after its gate passes, except that the P2 14-day trial in P2-Q1 runs in the background while P3 proceeds.
4. Pick up to six ready work packages whose `paths` do not overlap each other or any package in progress (at most four in lane B and two in lane U). Mark them in progress with their branch names, commit the state, and start one subagent per package using the prompt in [protocol.md](references/protocol.md#subagent-prompt).
5. When a subagent returns, start an independent reviewer subagent on its branch. Fix-and-review rounds continue until the reviewer reports no blocking findings or the package hits a stop condition. Then run the package's checks yourself, merge into `org/integration`, push, mark it done with the commands run and their results, and commit the state.
6. When every work package of a phase is done or parked, run that phase's gate from [protocol.md](references/protocol.md#gates). A passing gate is recorded in the state and the next phase begins. A failing gate creates fix work packages named `<gate>-fix-<n>` in the state's `extra` list and schedules them before anything else.
7. Continue until every work package is done or parked, then write the final report in `state/final-report.md` and push it.

Keep the state file the only record of progress; never infer progress from memory of an earlier conversation. Commit the state after every change so a new session or a context compaction can resume from it.

## Parking instead of stopping

When a work package meets a stop condition in [protocol.md](references/protocol.md#stop-conditions), do not wait for the owner. Record it under `parked` with the condition, the evidence, the decision needed, and your recommended answer; mark every dependent work package as blocked by it; and continue with all other ready work. Append the same entry to `state/decisions.md` in plain language so the owner can answer several decisions at once. When the owner answers in a later invocation, apply the answer, unpark, and resume.

## Reporting

At the end of every invocation, print a short status: phase, done count out of 80, packages in progress, parked decisions waiting for the owner, and the next ready packages. Report only checks that actually ran.
