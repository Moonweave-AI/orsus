---
kind: upgrade-guide
description: "The Home component drops its guided tour props and opens the tour through the sidebar checklist."
---

# Home guided tour opens from Getting started

English | [中文](guide.zh.md)

## Change

The Home component from `@moonweaveai/orsus-experimental-client-ui-home-inbox/client` used `onOpenTour` and `useTourStatus` to show the Welcome card and launch the guided tour. The package now registers the tour entry with the sidebar Getting started checklist. The tour opens on request.

## Migration

1. Remove `onOpenTour` and `useTourStatus` where you render `Home` directly. To include onboarding, mount the Home plugin in a shell that renders `sidebar.onboarding` and `shell.overlay`. [Package documentation](../../../../packages/experimental/client-ui-home-inbox/README.md)
2. Update first-run automation to open the sidebar checklist and choose Start guided tour. Verify that Home opens with the compact Getting started entry and that the tour opens after you select it.
