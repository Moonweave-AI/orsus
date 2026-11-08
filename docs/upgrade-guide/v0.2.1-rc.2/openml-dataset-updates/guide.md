---
kind: upgrade-guide
description: "OpenML F5 requires a dataset selector and returns public dataset versions."
---

# OpenML dataset updates require a dataset selector

English | [中文](guide.zh.md)

## Change

OpenML F5 previously read a study directory without input. It now reads the latest public versions of a selected dataset. Existing F5 subscriptions without a selector need to be recreated.

## Migration

1. In Feed, remove the old OpenML F5 subscription. Select OpenML F5 again and enter a public dataset ID or URL, such as `61` or `https://www.openml.org/d/61`.
2. Check that the results show versions of the selected dataset in descending order and that a retained version opens its description. Enable collection again if you want to keep receiving version updates.
