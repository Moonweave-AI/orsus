---
description: "Choose an Agent’s tools, prompt sections and skills through declarative presets. One process can run several compositions. Failed definitions remain visible, while existing Agents retain the composition they already use."
kind: "package-reference"
---

# @moonweaveai/orsus-agent-preset-registry

English | [中文](README.zh.md)

## Summary

Choose an Agent’s tools, prompt sections and skills through declarative presets. One process can run several compositions. Failed definitions remain visible, while existing Agents retain the composition they already use.

A resident may mount an isolated selection of its declared preset modules. Kept modules use the original row configuration and the binding is disposed with its Agent. A group isolating `compaction` is kept whatever the selection names, so a selection never removes history compaction.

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

The roster reports selection-locked preset IDs. A blank Session using such a preset keeps its composition when another preset is requested.

`overlay(ctx, { isolate, rows })` composes extra rows ahead of one Agent's preset rows inside an isolate group, so services such as `fs` or `subprocess` resolve to the overlay rows for that Agent alone; `overlay(ctx, undefined)` restores the preset composition. A third argument names the overlay's layer (default `default`, the environment binding's layer); layers compose in the order they were first set and a layer's change or failure leaves the others in place, so the capability installer can add rows next to an environment's. The overlay generation holds one use of the shared revision until it is collected, and a failed overlay keeps the previous one.

### Minimal configuration

```yaml
- id: agent-preset-registry
  name: '@moonweaveai/orsus-agent-preset-registry'
  config:
    default: standard
- id: preset-standard
  name: '@moonweaveai/orsus-agent-preset'
  config:
    id: standard
    plugins: []
```

| Field | Default | Meaning |
|---|---|---|
| `default` | required | Preset ID used when none is requested |

The Web definitions come from the `orsus-web-app` bundle. Definitions are ordinary plugin rows; the registry neither scans directories nor accepts preset paths. The `selectedDefault` volatile field of the `agent-preset-registry` entry retains the user default, which new sessions resolve over the deployment `default`. A profile patch may still carry the retired `modeSelectionEnabled` field; the registry declares no such field and neither reads nor rewrites it. The picker omits a declaration with `listed: false` unless it is the configured default. Explicit selection and resumed sessions resolve it by ID.

The `read` Remote returns a declaration’s child list as entry-list YAML, including `!!js` conditions. Creator mode authors complete compositions as bundle patches. The `managedPresets` volatile field stores presets saved through the authenticated profile settings form. Each value holds display details, literal system instructions, and selected file read, edit, or search tools. The form accepts only those fields. The Host resolves the installed modules and retains the session’s normal model and permission policy. Removing a form-owned preset hides it from new selections and keeps its ID resolvable for existing Sessions.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Each declaration eagerly creates a registry-owned scope and an in-memory Loader tree. Updating or removing a declaration retires its previous revision. Agents, children and temporary historical reads retain references; releasing the final reference disposes the retired tree. Plugin registrations inherit the preset scope, and the Agent scope’s parent link controls visibility. The Host continues to share the Agent loop.

A preset service provider and its consumers must share one `cordis:group` isolation realm. Entry-local isolation does not propagate through the Agent registration scope: ordinary Context lookup outside the group, including `agent.ctx`, still selects the Host realm. `agentPresets.serviceFor()` explicitly inspects the retained composition; it does not change ordinary service lookup.

Activation auditing checks imports, missing services and globally leaked services. Import failures, activation failures and leaks reject the mount. A row waiting for a Host service stays mounted, and every read and binding re-audits it after the Host Loader tree settles, so startup order does not decide the outcome. Failure prevents new bindings to that definition. Session logs retain the preset ID and blank-session selections; recovery after restart uses the current definition of that ID and rejects a missing definition. `select` leaves a blank Session that records the requested preset and already runs its current revision unchanged, without another selection record or `tools/change`.

`inspectCompositions()` reads all revisions retained by this registry; passing an Agent context selects its exact revision, or returns an empty list when it has no binding here. Each `AgentPresetInspection` contains a preset ID, detached active-module references with their resolution bases, and leaked-service names. Inspectors query the runtime service rather than a module-local mount table; the results contain no Loader trees or fibers. [composition-inventory.ts](src/composition-inventory.ts) defines these records.

| File | Responsibility |
|---|---|
| [index.ts](src/index.ts) | Registration, revisions and Agent bindings |
| [mount.ts](src/mount.ts) | Scoped plugin trees and activation auditing |

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Scope](../../core/scope/README.md) — Registration isolation.
- [Agent](../../core/agent/README.md) — Session runtime.
- [Cordis](../../../docs/cordis-primer.md) — Plugin configuration and lifecycle.

<a id="model-experience"></a>
## Model Experience

### Preset selection

#### What the model sees

The selected preset’s plugins supply model-visible tools and prompt sections. A form-owned preset also appends its saved `instructions` as a literal system prompt section.

#### Token effect

A form-owned preset adds the tokens in its instruction text. Each mounted plugin row declares its own tools and sections.

#### KV Cache effect

Existing Agents retain their plugins and prompts. New Agents build their prefixes from the current definition.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Presets are not security sandboxes: YAML and plugins can execute Host code. A user override replaces the complete child list and does not automatically merge future changes to the builtin list. Old revision implementations are not retained across process restarts.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
