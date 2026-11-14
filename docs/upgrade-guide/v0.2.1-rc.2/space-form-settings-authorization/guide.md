---
kind: upgrade-guide
description: "Saved Space forms require a verified rule authorizer to enable on-submit automation."
---

# Space form settings authorization

English | [中文](guide.zh.md)

## Change

Saved forms continue to accept responses according to their existing configuration. On-submit rules from a form saved before verified form settings remain idle until an authorized editor saves them again. For form views, `space/saveView` accepts the basic view fields. The settings editor writes the field selection, submitter policy, and rule bindings through the verified Space connection.

## Migration

1. Open the saved form as the current authorizer of the rules to bind. Choose **Form settings**, select the rules, and save.
2. If your Client previously sent form settings through `space/saveView`, switch to `form/getEditor` and `form/saveSettings` over the verified member connection. The request supplies the view ID and settings. The Host records the authorizer.
3. Submit a test response and check the selected rule's run history. See the [form view reference](../../../../packages/experimental/client-ui-space-views/README.md#form-view).
