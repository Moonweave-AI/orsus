---
kind: upgrade-guide
description: "One organization page replaces the Org chart, Members & Agents, and Workforce pages and removes their workforce, template, history, and capability Remotes."
---

# One organization page replaces the Workforce pages

English | [中文](guide.zh.md)

## Change

`@moonweaveai/cantilune-experimental-client-ui-org` now serves one page, **Org and agents** (`org-chart`). The `workforce` and `org-residents` panels are removed. The page has no requisition, assembly, probation, offboarding, rehire, team template, or team history controls. The [Workforce](../../../../packages/experimental/workforce/README.md) service keeps its records and admission checks; a pending requisition or interrupted offboarding cannot be continued from this package.

Wire and package changes:

- All `workforcePage/*` and `orgTeamTemplates/*` Remotes, `orgChart/circleHistory`, `orgChart/restoreCircleRevision`, and `residentProfile/capabilityInventory` are removed, including their member peer allowlist entries.
- In `orgChart`, teams and roles carry `responsibility` in place of `purpose`, `domains`, and `accountabilities`. Role holders carry only `kind`, `id`, and `name`; heartbeat, autonomy, and spend fields are removed. `residentProfile/listRoster` reports agent status and daily spend.
- The package exports `./workforce-types` and `./templates-types` are removed.
- The `orgChart.*` and `workforce.*` configuration keys are removed. `spaceId` remains.

When the organization page is mounted, the Space member view moves to its roster and member drawers. The Space creation wizard no longer offers member invitation or agent creation steps.

## Migration

1. In `cordis.yml` and patches, delete the `orgChart` and `workforce` keys from the `@moonweaveai/cantilune-experimental-client-ui-org` entry. Keep `spaceId`.
2. In Remote clients, remove calls to the removed methods. Send and read `responsibility` in `orgChart` team and role messages.
3. Replace imports from `./workforce-types` and `./templates-types`; Workforce record types come from `@moonweaveai/cantilune-experimental-workforce`.
4. Invite members from **Invite member** on the organization page.
5. Confirm the Host starts, **Org and agents** appears in the sidebar, and its roster lists Space members. See the [people package reference](../../../../packages/experimental/client-ui-people/README.md).
