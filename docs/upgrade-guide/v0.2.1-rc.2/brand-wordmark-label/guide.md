---
kind: upgrade-guide
description: "The public BrandWordmark component now requires a localized label prop."
---

# Supply a label to `BrandWordmark`

English | [中文](guide.zh.md)

## Change

`BrandWordmark` from `@moonweaveai/cantilune-client-ui-primitives` previously drew a fixed name as part of its artwork. It now displays the localized text supplied through its required `label` prop. The built-in sidebar supplies this prop automatically.

## Migration

1. At every direct `BrandWordmark` render site, pass the localized product name as `label`. For the official name, use `<BrandWordmark label={t('brand.officialWordmark')} />` from a Client slot with a locale seat.
2. Typecheck the client and confirm that the wordmark displays the expected name. Keep `includeMark={false}` when the mark is rendered separately.
