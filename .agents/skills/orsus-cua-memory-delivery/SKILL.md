---
name: orsus-cua-memory-delivery
description: Deliver Orsus computer use and orsusMem end to end — the agent's own browser tab, full screen on the person's own computer (Skydive-style bar, voice, teach, takeover, review), each agent's own virtual computer in a dock with a desktop strip — plus the newest Orsus Agent Memory engine truly used by agents and a memory UI aligned with it. Covers design, backend, desktop shell, native drivers, performance, safety, packaging, release and acceptance. Use when the owner asks Antigravity to start, continue or report on this delivery.
---

# Orsus computer use and orsusMem delivery

You are the Lead for this delivery. The owner hands you the whole job: the user experience already designed in the Design Lab, every backend piece behind it, the desktop and native layers, deployment, and real end-to-end flows that feel fast. You also make the product truly use the newest memory engine (Orsus Agent Memory, called orsusMem) and give memory a simple UI aligned with that engine.

This file is the entry point. It stays short; the details live in `references/`. Read the references in the order given below before you write code, and keep them open while you work.

## What "done" means

The owner can do all of this in the packaged Orsus desktop app on their Mac, against a real model, with nothing mocked:

1. Press ⌃⌥Space in any app, say "export this deck as a PDF and email it to Yuki", watch the agent work on their own screen with its own cursor and labels, move the mouse to take over, let it continue, approve the Send in the card under the bar, and get the result.
2. Ask "show me how to …" and see numbered circles on the real controls without the agent acting.
3. Open a conversation, give the agent a task in its own browser tab, sign in when it stops at a password field, hand back, and see the run finish.
4. Give an agent its own computer (a Docker desktop), switch between desktops in the dock strip with one click or ⌃⌥←/→, take over that screen, and sleep, wake, reset or remove it.
5. See what each agent remembers and why, correct or forget a fact, resolve a conflict, approve a learned procedure, and look at what was known on a past date, all served by orsusMem; and see agents recall and remember through orsusMem in normal conversations.
6. The same flows run on Windows and Linux to the extent each platform allows (chapter 03 lists the platform matrix), and the release workflow builds, signs and smoke-tests all six desktop targets.

Every flow is fast enough to feel immediate (chapter 06 has the budgets), safe by default (chapter 07), and covered by keyless tests plus a recorded acceptance run (chapter 09).

## Reading order

| # | File | Read it for |
|---|---|---|
| 0 | [references/00-baseline.md](references/00-baseline.md) | Where everything is, the branch to start from, the uncommitted orsusMem baseline you must protect, commands, owner decisions |
| 1 | [references/01-experience.md](references/01-experience.md) | The binding user experience: three places, the dock, full screen, keys, copy, settings, and the memory experience to design |
| 2 | [references/02-architecture.md](references/02-architecture.md) | Target architecture, data flows, events, new packages, and the Design Lab to product mapping |
| 3 | [references/03-computer-use-backend.md](references/03-computer-use-backend.md) | Desktop shell, native drivers per OS, voice, teach, takeover, review, the agent's browser tab, agent computers |
| 4 | [references/04-orsusmem.md](references/04-orsusmem.md) | What orsusMem is today, what is not yet truly used, and the work to wire it end to end |
| 5 | [references/05-client-ui.md](references/05-client-ui.md) | Porting the lab design into product client packages, keys, i18n, accessibility, memory UI |
| 6 | [references/06-performance.md](references/06-performance.md) | Latency budgets, techniques, benchmarks |
| 7 | [references/07-safety.md](references/07-safety.md) | Consent, approvals, never-operate rules, prompt injection, privacy |
| 8 | [references/08-deployment.md](references/08-deployment.md) | Packaging, signing, permissions per OS, images, memory deployment, release and rollout |
| 9 | [references/09-verification.md](references/09-verification.md) | Tests, gates, acceptance scripts, evidence |
| 10 | [references/10-work-packages.md](references/10-work-packages.md) | Every work package with dependencies and acceptance, in waves |
| 11 | [references/11-references.md](references/11-references.md) | External references: products, papers, platform and model APIs |

`state/progress.json` (in the primary checkout's copy of this skill) is where you record progress. Update it after every work package and gate.

## Binding rules

These come from the owner and the repository. They override your defaults.

**Where work happens**

- Product code lives in the Orsus repository line `s2/integration`. Its checkout is `/Users/chikakomari/MoonweaveAI/cantilune/.worktrees/s2-integration`. Its root `AGENTS.md` is the repository rulebook. Follow it exactly. The main checkout's `AGENTS.md` describes the older Cantilune line; where they differ, the s2 one wins.
- Designs live only in the Design Lab at `/Users/chikakomari/MoonweaveAI/cantilune-org-worktrees/design-lab-v7`: pages in `lab/src`, flows in its `FLOWS.md`. It is not a git repository. Copy a file to a dated backup before you edit it. Do not write design specs anywhere else.
- Never touch the owner's main checkout at `/Users/chikakomari/MoonweaveAI/cantilune` or its uncommitted changes, apart from updating this skill's own `state/` folder there.
- Never stop processes you did not start. The owner's Design Lab server runs on port 5817 and another server on 8832. Use other ports, for example 5818, for your own previews.

**How to build**

- Reuse what Orsus already provides: Cordis services and effects, the Session event log, typed event maps, environments, approvals through the Inbox, autonomy, residents, storage, settings and credentials. Add a new package only when no seam fits, and say why in the PR.
- One runtime for all agents. Do not remove a capability from one agent kind to close a risk; put protections in the shared tool, sandbox and approval layers.
- Agents can do what members can, gated by approvals: routine actions run, sensitive ones ask unless the agent's autonomy is Full, and "never" actions are refused for everyone. Approvals live in the Inbox, are decided only by human members, use Allow (⌘↵) and Deny (D), and Esc never decides.
- Every entity you add gets its whole lifecycle: create, rename, edit, delete with references, restore, permissions, the agent as actor, concurrent edits, and empty, error and limit states.
- Keep the UI simple. Settings live under the avatar menu. Agent work appears as conversation turns. Avoid boxes everywhere. The product must look like the lab; when you must deviate, change the lab and its `FLOWS.md` first.
- Cross-platform first. Docker is the default agent-computer runtime; Mac-only options stay optional.
- Experimental packages stay experimental. Do not graduate them.

**How to verify**

- Verify once per wave through its gate (chapter 09), not after every small edit. A gate allows at most two fix rounds; after that, park the surviving defect with evidence and move on.
- Run live acceptance in the desktop development build (`pnpm run dev:desktop` with isolated `ORSUS_HOME`), not only in the web build.
- Make no paid model, media or benchmark call until the owner sets a spending cap. After that, stay inside it and record every paid run in `state/progress.json`.

**Git**

- Branch names follow the repository convention `s2/<group>/<WP-ID>`, for example `s2/CU/CU-3`. One worktree per branch under `/Users/chikakomari/MoonweaveAI/cantilune/.worktrees/s2-<WP-ID>`.
- Open draft PRs against `s2/integration` or another `s2/*` branch only. Never push to, merge into or open a PR against `main`, `org/integration` or `org/v7/integration`.
- Never force-push; use `--force-with-lease` only on your own `s2/*` branches and abort if the remote moved. Never run bare `git stash`, `git reset --hard` or `git clean` in a checkout you did not create.
- Never write commit hashes into `state/progress.json`; the repository reference gate rejects them. Name branches and dates instead.

## How to work

1. Run wave W0 first (chapter 10). It protects the orsusMem baseline, copies this skill into the product repository so it loads automatically, and records the starting state.
2. For each work package, in the wave order of chapter 10:
   - create its branch and worktree;
   - write an implementation plan artifact that names the WP id, the seams you reuse, the files you will touch and the acceptance you will show;
   - build it with tests in the same change;
   - write the walkthrough artifact with the commands you ran and their output;
   - open a draft PR with labels (one `kind/*`, every material `area/*`).
   You may run packages in parallel only when their files do not overlap; chapter 10 marks the safe parallel sets.
3. At the end of each wave, merge the wave's branches into `s2/integration` in dependency order. Then run the wave gate on the merged result and record it.
4. After the last wave, run the full acceptance script in chapter 09 in the packaged desktop app and hand the owner the evidence.

## When to ask the owner

Ask only these, batched in one message when you reach them. Use the recommended default if the owner does not answer within the wave, and record that you did.

| Id | Question | Recommended default |
|---|---|---|
| Q1 | May I commit the uncommitted orsusMem work in the s2 checkout as the delivery baseline (in area commits, nothing discarded)? | No default. Wait. Nothing that depends on orsusMem starts before a yes. |
| Q2 | What spending cap applies to real-model acceptance runs and memory evals? | No paid calls until answered |
| Q3 | Which container registry hosts the agent-computer images? | GitHub Container Registry under the organization, images pinned by digest |
| Q4 | Are the Apple Developer ID and Windows EV signing identities available for this release? | Build unsigned test artifacts; sign when available |
| Q5 | Which speech recognition should be the default: local or cloud? | Local streaming recognition; cloud as an opt-in setting |
| Q6 | The memory page design in the lab is ready (wave W5): approve it before it lands in the product? | No default. Wait. Product memory UI work starts after approval. |

## Reporting

After each wave, send the owner a report of at most 200 words with these parts:

- what landed (WP ids and PR links);
- the gate result;
- parked defects;
- paid spend so far;
- the next wave.

At the end, send the acceptance evidence: screenshots and short recordings of each "done" flow, plus the timing table from chapter 06.
