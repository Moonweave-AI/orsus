---
description: "Computer-use action guard on cua/before-action enforcing never-operate rules, sensitive-step classification, taint and recipient escalation, and target-fingerprinted computerAct approvals."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-computer-use-guard

English | [中文](README.zh.md)

## Summary

`@moonweaveai/orsus-experimental-computer-use-guard` listens on the `cua/before-action` Cordis waterfall before any OS input is dispatched. It enforces seven unconditional never-operate rules across every agent and autonomy level, classifies sensitive committing actions using model-declared intent, localized English and Chinese vocabularies, versioned app-specific rules, install pop-up detection, and recipient plan-pinning, escalates tainted or unpinned steps even under Full autonomy, and sends target-fingerprinted `computerAct` approval payloads carrying zoomed target crops and agent summaries to `ctx.approval` and the Human Inbox.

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

Choose this package whenever a Host composition runs computer-use actions through `@moonweaveai/orsus-cua` or `@moonweaveai/orsus-experimental-screen-session` and requires shared safety enforcement across every agent kind without modifying the agent loop or individual drivers.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-computer-use-guard'
  config:
    matchCurrentProcessPid: true
    defaultFullAutonomy: false
    untrustedRecipientReason: 'This recipient came from the page'
```

| Field | Default | Meaning |
|---|---|---|
| `orsusAppIdentities` | `['ai.moonweave.orsus', 'ai.moonweave.orsus.*', 'Orsus', 'Orsus Desktop']` | Bundle ids, display names, or wildcard patterns identifying Orsus itself (`NEVER_OPERATE_ORSUS`). |
| `passwordManagerIdentities` | 1Password, Bitwarden, KeePassXC, Keychain Access, LastPass, Dashlane, Proton Pass, KeePass | App identities and wildcard patterns refused unconditionally (`NEVER_PASSWORD_MANAGER`). |
| `osSecurityPaneIdentifiers` | macOS Privacy & Security, Windows Security/Defender/UAC, Linux privacy panes | Direct identifiers or titles of OS privacy and security panes (`NEVER_OS_PRIVACY_SETTINGS`). |
| `osSettingsAppIdentities` | System Settings, System Preferences, GNOME/KDE settings | General OS Settings host apps whose security sub-panes are checked against `osSecurityPaneKeywords`. |
| `osSecurityPaneKeywords` | Privacy, security, accessibility, screen recording, firewall, UAC, EN/ZH terms | Sub-pane terms refused inside general OS Settings apps (`NEVER_OS_PRIVACY_SETTINGS`). |
| `secureFieldRoles` | `AXSecureTextField`, `IsPassword`, `password-text`, `input[type=password]`, `secure-text-field` | Role or accessibility identifier tokens refused for `typeText`, `paste`, and `setValue` (`NEVER_SECURE_FIELD`). |
| `paymentVocabulary` | EN and ZH payment labels (`pay`, `pay now`, `checkout`, `支付`, `立即支付`, …) | Terms refused unconditionally alongside `declaredIntent: 'pay'` (`NEVER_PAYMENT`). |
| `captchaVocabulary` | `recaptcha`, `hcaptcha`, `turnstile`, `verify you are human`, `人机验证`, … | CAPTCHA and anti-bot challenge labels refused unconditionally (`NEVER_CAPTCHA`). |
| `guardSettingsVocabulary` | `computer-use-guard`, `never-operate`, `approval policy`, `guard settings` | Guard and approval configuration identifiers refused unconditionally (`NEVER_GUARD_SETTINGS`). |
| `commitVocabulary` | Per-locale `en` and `zh` committing verbs | Localized committing button and control terms classified as sensitive. |
| `popupInstallVocabulary` | `install`, `allow`, `grant`, `trust`, `enable extension`, `安装`, `允许`, `授权` | Unexpected install and permission pop-up verbs classified as sensitive. |
| `appRules` | Loaded from shipped `runtime/default-app-rules.json` | Versioned app-specific committing rules (Mail send chords, chat Enter, Finder delete, browser submit). |
| `untrustedRecipientReason` | `'This recipient came from the page'` | Escalation reason attached when a committing step recipient does not match the prompt or allowed contacts. |
| `matchCurrentProcessPid` | `true` | Refuses targets matching the current Host process PID under `NEVER_OPERATE_ORSUS`. |
| `defaultFullAutonomy` | `false` | Fallback autonomy mode when no resident charter or custom resolver applies (`false` requires Ask). |
| `cropMarginPoints` | `48` | Logical points of surroundings shown above and below the target in the approval picture; the sides show three times as much. |

Unknown top-level or rule keys, blank list items, empty locale keys, and duplicate rule ids fail loud during `resolveConfig()` at plugin load.

### Using the plugin and exports

Mount the plugin in Cordis (`apply` or `createComputerUseGuardPlugin(options)`) to protect every `cua/before-action` dispatch automatically. Pure classification and configuration resolution are also exported for direct unit testing and tooling:

| Export | Purpose |
|---|---|
| `Config` / `resolveConfig(input, runtime?)` / `validateConfigAtLoad(config)` | Validates and freezes deployment configuration and the shipped versioned `runtime/default-app-rules.json` bundle. |
| `classifyCuaAction(input, resolvedConfig)` | Pure deterministic classifier returning `{ kind: 'never' }`, `{ kind: 'sensitive' }`, or `{ kind: 'routine' }`. |
| `registerComputerUseGuard(ctx, resolvedConfig, options?)` | Registers the prepended `cua/before-action` waterfall listener and human-prompt observer, returning a disposer. |
| `createComputerUseGuardPlugin(options?)` / `apply(ctx, config)` | Cordis plugin factory and default entrypoint registering listeners inside `ctx.effect()`. |

<a id="understand-the-implementation"></a>
## Understand the implementation

**Precedence and stricter-class rule.** `classifyCuaAction` always evaluates all seven never-operate rules before sensitive rules, and sensitive rules before routine fallback. When model-declared intent (`none` or omitted) disagrees with observed payment vocabulary, commit vocabulary, app rules, or recipient checks, the stricter class wins. ASCII vocabulary terms match on alphanumeric word boundaries so terms such as `pay` match `"Pay now"` without matching `"payload"`, while CJK terms match by normalized substring containment.

**Autonomy, taint, and fail-closed approvals.** Routine actions always delegate through `await next()`. Sensitive actions run without prompting only when the executing agent has Full autonomy, `ctx.taint` does not report the Session as untrusted, and recipient plan-pinning found no untrusted recipient; those runs record an `autonomy-level` audit pair via `ctx.approval.record` when a turn is open. All other sensitive actions build a `ComputerActApprovalPayload` (requesting a target crop from optional `ctx.get('hostScreen')?.cropLatestFrame(...)` with fallback to `action.frameAttachmentId`, and marking `whatGoesOut.summary` as an agent summary) and call `ctx.approval.request` with `freshApproval: true` and a deterministic `targetFingerprint`; the UI host bridge (`DesktopScreenHostBridge`) owns `ctx.screenSession` `enterReview` and `resolveReview` transitions across the unified review queue. Only `'allowed-once'` delegates to `await next()`; `'rejected'`, `'cancelled'`, `'unavailable'`, missing `ctx.approval`, or asks outside an open turn fail closed with structured refusal codes (`ACTION_APPROVAL_DENIED` or `ACTION_APPROVAL_UNAVAILABLE`).

**A refused action ends the turn.** When a person rejects the approval of a `cua` or browser tool call, the plugin cancels the running turn once that call records its refused result (`turn/end` reason `aborted`, hook reason `computer-use-guard/refused`), so the model takes no further step. Queued user messages are kept. A rejection by the `never` approval policy, and refusals of other tools, leave the turn running.

**Lifecycle and disposal.** All listeners (`cua/before-action`, `session/event` for tracking the latest human prompt per Session, and `session/disposed` for map cleanup) register inside `ctx.effect()` and release cleanly when the plugin unloads.

<a id="further-exploration"></a>
## Further Exploration

- [CUA runtime](../cua/README.md) — `cua/before-action` waterfall and `enforceCuaBeforeAction` enforcement path.
- [User approval](../../interaction/user-approval/README.md) — `ApprovalService` and `ComputerActApprovalPayload` shared across review cards and Inbox.
- [Human inbox](../human-inbox/README.md) — durable approval items preserving `computerAct` metadata for resident and mirrored Sessions.
- [Screen session](../screen-session/README.md) — full-screen state machine whose `review` transitions are owned by the docked screen bar bridge.

<a id="model-experience"></a>
## Model Experience

### Refusals and approval gating

#### What the model sees

The guard adds no prompt sections or standalone tools. When a never-operate rule refuses an action, the model receives a structured tool error containing the refusal code (`NEVER_OPERATE_ORSUS`, `NEVER_PASSWORD_MANAGER`, `NEVER_OS_PRIVACY_SETTINGS`, `NEVER_SECURE_FIELD`, `NEVER_PAYMENT`, `NEVER_CAPTCHA`, or `NEVER_GUARD_SETTINGS`), why the action was refused, and the one-line guidance explaining what the person can do themselves. Approved sensitive steps record standard `approval/asked` and `approval/decided` audit events in the Session log.

#### Token effect

Routine actions add zero tokens. Refused actions add only the concise tool-error text returned to the model.

#### KV Cache effect

The plugin does not modify system prompts or cached request prefixes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The approval picture needs a captured frame.** For an action on this computer, the package cuts the target out of the latest frame with `ctx.get('hostScreen')` and stores it with `ctx.get('attachments')`. Without either service, without target bounds, or when the cut-out fails, the approval shows the whole frame in `action.frameAttachmentId`.
- **Browser tab sign-in handoff and injection evaluation suites follow in later work packages.** Sign-in view reparenting (`BT-2`) and expanded local prompt-injection fixtures (`SF-1`, `SF-2`) build on this guard's refusal codes and taint escalation.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
