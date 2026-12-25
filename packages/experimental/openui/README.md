---
description: "Answers with live interface parts: an Orsus part library for OpenUI Lang, its system-prompt section, and its renderer for openui fences in assistant messages."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-openui

English | [中文](README.zh.md)

## Summary

An agent can answer with figures, tables, charts, forms, and buttons instead of text alone. It writes a fenced block with the language `openui`, and the conversation draws it with Orsus parts in the current theme while the text is still arriving. A button never acts by itself: it puts a request into the message box or opens a link. Copied messages carry the readable text of each block.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Choose this package when answers should compare figures, show a table or chart, collect a few values, or offer a next step. The `ui` JSON fences of the Markdown renderer keep drawing beside it.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-openui'
```

| Field | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Whether the model is told about the parts. Stored blocks keep drawing when this is off. |

A profile that mounts this package turns off `includeRichLayoutGuidance` on the system prompt, so the model reads one description of interface blocks.

### Parts

`Stack`, `Grid`, `Card`, `Heading`, `Text`, `Stat`, `Table`, `BarChart`, `LineChart`, `AreaChart`, `ShareChart`, `Progress`, `Callout`, `Steps`, `Tabs`, `List`, `Badge`, `Image`, `Link`, `Button`, `Form`, `TextField`, `NumberField`, `Select`, `Checkbox`, `DateField`, `Slider`, `Calc`, `Checklist`.

### What a person can change on screen

Tabs or a period switch, sorting and filtering of a table, rows that open, a slider or number field that a `Calc` follows, a checklist, the chart marker (pointer or arrow keys), and the chart legend all act at once without a model. `Calc` offers sum, difference, product, ratio, minimum, maximum, and round; no text is evaluated. Figures count up and charts draw in once while an answer arrives; a stored answer and reduced motion show the final state at once.

### Buttons

| Action | What happens |
|---|---|
| `@ToAssistant("...")` or none | The message, with the values of the button's form, goes into the message box. The person sends it. |
| `@OpenUrl("...")` | An `http` or `https` address without credentials opens the way other links of the conversation open. |
| `@Call(connection, operation, input)` | A request to run the operation through `connector_call` goes into the message box. The person sends it and the operation asks for approval as usual. |

<a id="understand-the-implementation"></a>
## Understand the implementation

**One schema.** `src/schema.ts` is React-free and names every part, its arguments in order, and its limits. The Host generates the prompt section from it and the browser builds the renderer from it. Argument order is part of the language, so reordering arguments changes the meaning of blocks already in Session logs.

**Drawing.** The browser registers the `conversation.chat.fence` slot of the Chat view for `openui` and `openui-lang`. Only the text of assistant messages is offered to that slot; tool results, reasoning, and pages stay code. While a fence grows, finished parts stay mounted and the block never gets shorter. A complete block that yields nothing shows its source as code with one line; a block with dropped parts says so. Before anything parses a block, its statements are sized with every name written out: a program with `@Each`, `Query`, `Mutation`, a `$` variable, names that reach each other, or a statement over the expansion limit is shown as code, and copying it keeps the source.

**Model-visible content.** A block is part of the assistant message, so the Session log already holds it and replay draws it again. A request from a button reaches the model only as the message the person sends.

**Library boundaries.** The renderer gets no tool provider, so `Query` and `Mutation` run nothing, and `publishObservability` is off. `bundle-plugin.ts` removes the developer widget and the usage report from the libraries while bundling, and fails the build when an upgrade moves either.

<a id="model-experience"></a>
## Model Experience

### Interface parts section

#### What the model sees

One system-prompt section named `openui:interface-parts`: when to use a block and when plain text, the syntax of OpenUI Lang, the signature of every part and of the three actions, and two examples.

#### Token effect

A fixed cost of roughly two and a half thousand tokens per request while the plugin is mounted and enabled. A block in an answer stays in history until compaction.

#### KV Cache effect

The text depends on no time, identity, or configuration value, so it keeps the request prefix stable. Upgrading the parts changes the prefix once.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Buttons wait for the end** — while the answer is still arriving, the other parts are usable and buttons are disabled.
- **No live data** — a block shows the values the model wrote; it does not fetch or refresh.
- **On-screen changes are not saved** — form values, sorting, and ticks last while the block is on screen; field values reach the Session only through a sent message.
- **Chat view only** — channel messages and pages show the source as code.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
