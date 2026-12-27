---
kind: upgrade-guide
description: "The HTTP route /api/workbench.proxy of the Session workbench is removed."
---

# The `/api/workbench.proxy` route is removed

English | [中文](guide.zh.md)

## Change

The Session workbench served foreign pages from the Orsus origin through `/api/workbench.proxy`, which gave those pages the access of the application. The route is removed. A script or plugin that requested it now receives the response for an unknown route.

## Migration

1. Open the page directly in the [Sidebar Browser](../../../../packages/client/ui-sidebar-browser/README.md), or load its address from your own code.
2. Confirm that no file of yours contains `workbench.proxy`.
