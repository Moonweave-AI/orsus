---
kind: upgrade-guide
description: "orsus web and Desktop now share one Web composition that includes org-system-profile, removes ORSUS_DESKTOP_MINIMAL, and retires three workspace-covered optional bundles from OPTIONAL_BUNDLES."
---

# One Web composition for Web and Desktop

English | [中文](guide.zh.md)

## Change

`orsus web` (`orsus --profile web`) and `orsus <name> --from-default-profile web` now select `@moonweaveai/orsus-base`, `@moonweaveai/orsus-web-app`, and `@moonweaveai/orsus-experimental-org-system-profile` (`WORKSPACE_BUNDLES`), matching Desktop. Loading a stored profile under `$ORSUS_HOME/profiles/` that lists `@moonweaveai/orsus-web-app` inserts `@moonweaveai/orsus-experimental-org-system-profile` directly behind it while keeping later user bundles in order. `ORSUS_DESKTOP_MINIMAL` and `DESKTOP_DEFAULT_BUNDLES` are removed from Desktop.

`@moonweaveai/orsus-experimental-agent-team-profile`, `@moonweaveai/orsus-experimental-auto-review`, and `@moonweaveai/orsus-experimental-plugin-market-bundle` are already mounted by the workspace layer. They are removed from `OPTIONAL_BUNDLES` and from `@moonweaveai/orsus` CLI dependencies, and loading a stored profile that carries `@moonweaveai/orsus-experimental-org-system-profile` drops them from `orsus.profile.bundles` while leaving `dependencies` and profiles without the workspace layer unchanged. In the unified Web composition, `org-system-profile` enables `ui-sidebar-browser`, sets `page: false` on `ui-plugin-manager`, and disables `ui-schedule`, `ui-sidebar-files`, and `ui-permission` in favor of `client-ui-customize`, `client-ui-files`, and `client-ui-session-workbench`.

The workspace composition keeps its records in the database `storages/orsus.sqlite`. Reminders, feed subscriptions, Data Tree records, and work records that `orsus web` kept as `storages/*.json` files are copied into it at the first start. Where Desktop used the same home, records of both stay; a record with the same key keeps the database value. The files remain in place and are not read again.

## Migration

1. Remove `ORSUS_DESKTOP_MINIMAL` from launch scripts and environment configurations; both `orsus web` and Desktop boot the workspace composition.
2. Remove `orsus plugin --profile web add @moonweaveai/orsus-experimental-org-system-profile` and `add` commands for `agent-team-profile`, `auto-review`, or `plugin-market-bundle` on Web or Desktop profiles from setup scripts. Stored Web and Desktop profiles update `orsus.profile.bundles` automatically on next load.
3. If a non-Web profile such as `headless` selected `agent-team-profile`, `auto-review`, or `plugin-market-bundle` without installing it locally, run `orsus plugin --profile headless add <package>` so that profile owns its dependency.
4. Run `orsus --profile web --dump-default-config` and confirm that `# == @moonweaveai/orsus-experimental-org-system-profile` appears after `@moonweaveai/orsus-web-app`.
5. Open Customize → Automations and the Feed page once and confirm that your reminders and subscriptions are there. If a reminder exists twice because you set it in both applications, delete one.
