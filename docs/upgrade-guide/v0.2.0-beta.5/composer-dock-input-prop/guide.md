---
kind: upgrade-guide
description: "Composer dock entries no longer receive the draft state as the `input` owner prop."
---

# Read the draft in composer dock entries through `useInput`

English | [中文](guide.zh.md)

## Change

Client plugins that register in the `conversation.input.dock` slot received `session` and `input` as owner props, so every dock entry rendered on every keystroke. `InputZone` now holds only `session`.

## Migration

1. In a `conversation.input.dock` entry, replace `props.input` with `props.useInput(selector)`, selecting only the fields the entry shows, for example `props.useInput(input => input.queue)`.
2. Verify by typing in the message box: an entry that does not select the draft does not render again.
