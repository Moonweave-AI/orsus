---
kind: upgrade-guide
description: "Airbnb F2 defaults to Travel Map trips, and the Connections roster now requires an explicit view."
---

# Airbnb F2 defaults to shared trips

English | [中文](guide.zh.md)

## Change

Airbnb F2 previously read your Connections roster when you left the view unset. It now reads the first Travel Map page of trips shared by your accepted connections. Existing F2 subscriptions with no resource use the new default.

## Migration

1. To keep collecting the roster, select **Connections** in Desktop Feed. Recreate any roster subscription with that view selected. API callers use `connections` as the resource.
2. Read Airbnb F2 with **Connections** selected and confirm that the result lists members.
