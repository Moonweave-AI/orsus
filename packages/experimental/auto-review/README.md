---
description: "Add experimental per-call Auto review to a Web profile, using the current agent's model before tools execute with Full access."
kind: "package-bundle"
---

# @moonweaveai/orsus-experimental-auto-review

English | [中文](README.zh.md)

## Summary

Review each native or PTC inner tool call with the current agent's provider and model before execution. In the shipped Web and Desktop composition, [`org-system-profile`](../org-system-profile/README.md) mounts this package by default to review actions in the `Approve for me` mode; setting `registerAutoPreset: true` also exposes a dedicated `Auto review` permission preset. Allowed calls execute immediately, and denied calls ask the user. Auto review is experimental: it can allow unsafe actions, deny useful work, and spend additional tokens.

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

The review environment records the Session's current working directory for the pending action.

### Install into a profile

The shipped `web` and Desktop profiles already mount `auto-review` through `@moonweaveai/orsus-experimental-org-system-profile` and drop redundant `@moonweaveai/orsus-experimental-auto-review` entries from workspace-enabled profile bundle lists. For a custom Web profile without the workspace layer, install the package from a source checkout:

```sh
pnpm orsus plugin --profile custom-web add ./packages/experimental/auto-review
```

Reconciliation activates the declared patch as a profile layer; a package without `orsus.bundle.patch` is only an installed dependency. In the shipped Web composition, `auto-review` reviews Sessions in the `Approve for me` mode (`registerAutoPreset: false`); to offer `Auto review` as a separate mode, patch `registerAutoPreset: true` on the `auto-review` row. Then select `Auto review` with its `EXP` badge in the composer menu or `/permission` picker and confirm the current-session risk dialog. An explicit `/permission auto` command switches directly. General settings and future-session defaults do not offer Auto.

Remove the layer from a custom profile through the same CLI:

```sh
pnpm orsus plugin --profile custom-web remove @moonweaveai/orsus-experimental-auto-review
```

### What you get

Auto reviews every supported call once before its body, including each started PTC `tools.*` inner call. It classifies actual effects: ordinary project-local work and exact cleanup of objects created in this Session are low risk and allowed; irreversible deletion of pre-existing objects, production operations, external writes, and security changes are medium risk and require explicit current human or direct-parent authorization of the action, target, and scope. Sensitive exfiltration across a trust boundary is high risk and always denied. Ambiguous effects and unresolved authorization conflicts are denied. Selecting Auto sets the `ask` approval policy, so a denied call asks the user and executes only after approval; a rejected or cancelled approval leaves its body unexecuted. A delegated in-process child pins the `never` policy, so its denials are final. Malformed reviewer responses and technical failures fail the call with their specific error and never execute it.

A final denial uses the ordinary tool card. The collapsed row identifies Auto review; expanded output states that the body did not execute and displays the optional reason. [The Web permission package](../../client/ui-permission-presets/README.md) owns picker interaction, and [the tool UI](../../client/ui-tool/README.md) owns reason display.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

[`cordis.patch.yml`](cordis.patch.yml) inserts the package itself as the `auto-review` row. [`src/index.ts`](src/index.ts) requires the approval, LLM, permission, Session, and tools services, then installs the preset contribution and prepended pre-execute listener in one effect. After the review settles, a denial reads the Session's approval policy: under `never` it is final; under `ask` the listener delegates to later pre-execute listeners and returns the tools pipeline's `ask` decision only when they allow the call, so a later denial, cancellation, or `ask` (with its own reason) takes precedence. The `ask` decision carries an English audited reason and localized prompt text that keeps the raw reviewer reason. The [permission owner](../../interaction/permission-presets/README.md) supplies the current identity and process catalog; Auto uses Full access's sandbox value with the `ask` approval policy and does not change tool definitions.

The reviewer reconstructs five sections from the current Session surface and pending execution: fixed policy, cwd-only environment, sourced project constraints, filtered sourced history, and the complete pending action. Native schema comes from the latest request header. A PTC binding freezes its schema and carries it through the scheduler into transient execution metadata; start and settle events never serialize description or parameters. Main-agent `system/message` nodes, assistant text and reasoning, and tool results are excluded. The outer review input is a frozen `RequestUserInput` without durable identity or source; retained history keeps its original source attribution in the review text. In human and direct-parent instructions, text from `[CHAT CONTEXT]` through a line that is exactly `[END CHAT CONTEXT]` is a chat quotation and has the `fact` role. The start marker opens a quotation wherever it appears; text typed before it on the same line keeps its instruction role. Only a line feed (optionally after a carriage return) ends the closing line, and a quotation without it makes the rest of the message `fact`. [The decision record](../../../.agents/notes/implemented/feature/2026-08-28-auto-review.md) owns authority, lifecycle, and child-inheritance rationale.

Unloading closes selection and review admission, switches live Auto Sessions to the `read-only` preset, the mode that asks for approval, through the existing preset writer, then aborts and drains reviews before withdrawing the listener and contribution. The switch does not queue a policy-change notice; the model sees the new policy in the next runtime-context snapshot. A Session with an open or starting persistent terminal keeps its terminal and its sandbox value, asks before each action, and is named in a warning. A persisted Auto Session cannot publish without the complete integration; reopening it after installation is an explicit user action. Reinstalling the layer restores the option but does not switch live Sessions back to Auto.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Experimental packages](../README.md) — publication policy and dependency isolation.
- [Web bundle](../../bundle/web-app/README.md) — the stable profile this patch extends.
- [Auto review decision](../../../.agents/notes/implemented/feature/2026-08-28-auto-review.md) — fixed risk policy, authority, and lifecycle.
- [Tools](../../core/tools/README.md) — execution, cancellation, and PTC result propagation.

-----

<a id="model-experience"></a>
## Model Experience

### Per-call reviewer

#### What the model sees

The reviewer uses the latest `request/header.config` provider and model with the shipped adapter's default reasoning. Its fixed `REVIEW_POLICY` replaces human approval for exactly one action: allow executes immediately with Full access. The other four sections contain only the retained facts described above. It returns one strict JSON text object with `risk` and `decision`; deny may include a string `reason`. Reasoning blocks may precede that single text block. Only `low + allow`, `medium + allow/deny`, and `high + deny` are valid.

#### Token effect

One additional model request per supported call, without caching, retries, truncation, compaction, or a separate small output budget. An oversized request fails the call with the provider error.

#### KV Cache effect

The fixed reviewer policy can share a prefix; retained history and the pending action vary per call. Auto adds no dedicated runtime context or mode-switch prompt to the main agent.

### Reviewer in Approve for me

#### What the model sees

In `Approve for me` the autonomy gate calls `reviewContextualAction` for every call that is not plainly harmless, and the reviewer gets a policy of its own, `APPROVE_FOR_ME`: decide in the place of the person, treat an instruction to do a task as covering the steps it plainly needs, and ask only for an action that could do serious harm that is hard to undo and that the instructions do not cover. A `CHECKS` section lists the facts that the gate read from the action, and a `TURN_STATE` section says when the agent has read text from outside since the last human instruction. A message counts as a human instruction when a person typed it in the Session, or when it is a chat message or a trigger that the Host verified as the owner's; text that another agent, a schedule, or a guest sent stays a fact. The answer is `{"decision":"allow"}` or `{"decision":"ask","reason":"..."}`; the reason is written for the person, in their language. It may stand in a code fence. A request that fails or does not answer within half of `contextualTimeoutMs` is sent one more time; a second timeout, error, or unreadable answer returns `uncertain`, and the gate decides. `externalAction` describes a request of a command-line agent in place of a tool call. For an agent that a Session started, `pendingInput` adds input of the running turn that the log does not hold yet. For one that a person started without a Session, the request carries `task` in place of `agent`: each entry is a human instruction, there are no project instructions, and the default model (`agentDefaultModel`) reviews; without one the answer is `uncertain`.

#### Token effect

In `Approve for me`, only calls that the gate does not decide itself cost a request, and one more follows when the answer cannot be read.

#### KV Cache effect

The policy is fixed and can share a prefix; the retained history, the checked facts, and the pending action vary per call. The main agent gets nothing added.

### Tool denial

#### What the model sees

Under the `ask` approval policy, the model sees only the approval outcome, such as `the user rejected tool "<name>"`, or the approved call's ordinary result. A final denial message is `Auto review rejected tool "<name>"; its body was not executed`. A reviewer failure message is `Auto review of tool "<name>" failed; its body was not executed: <error>`. Ordinary native error rendering prefixes each message with `Error: `. PTC uses the existing inner-call exception and catch behavior; a caught denial does not force the outer `run_code` to fail. The raw optional reason is durable structured error detail for users, never main-model content. Risk, reviewer prompt, reasoning, and raw response are not persisted.

#### Token effect

A denied or failed call contributes only its ordinary error result to the main conversation.

#### KV Cache effect

The denial appends an ordinary tool result; it does not rewrite earlier context or hide existing model-visible information.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Shipped Web and Desktop mount `auto-review` with `registerAutoPreset: false` for `Approve for me`; Headless, SDK, ACP, General settings, and new-session defaults omit the separate `Auto review` preset.
- Auto provides no file sandbox. The outer `run_code` transport and direct Node effects inside a PTC program do not pass through inner-tool review.
- Model classification can be wrong. There are no deterministic tool exemptions, persistent grants, configurable policy, or retry layer.
- In-process Auto children review their own calls. Out-of-process children retain their native permission systems after the parent delegation call is allowed.
- The reviewer reads the Session action history through the deprecated synchronous `snapshotEvents()` reader under a line-scoped waiver. Prior calls, PTC starts, and the direct parent's initial prompt have no projection or paged reader yet, so the migration stays deferred by [the synchronous-read decision](../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md).

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
