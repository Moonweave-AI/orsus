---
kind: upgrade-guide
description: "Removed experimental org, resident, planner, automations, and app-center UIs in favor of workspace-domain pages."
---

# Legacy organization, resident, planner, and automation pages removed

English | [中文](guide.zh.md)

## Change

- Removed `@moonweaveai/cantilune-experimental-client-ui-org` and `@moonweaveai/cantilune-experimental-client-ui-resident`, together with their `orgChart`, `orgGovernance`, and browser resident-profile surfaces.
- Removed the Planner calendar Remote and UI (`uiPlannerCalendar`, `planner/*`, `plannerBlockDomain`) from `@moonweaveai/cantilune-experimental-client-ui-home-inbox`; Home now reads `inbox` and `block` kinds through `workspaceDomain`.
- Removed the legacy Automations and App Center Remotes and pages (`automationsPage/*`, `appCenterPage/*`) from `@moonweaveai/cantilune-experimental-client-ui-goals-dashboards`; that package now owns only Goals and `workMetrics`.

## Migration

1. Remove `@moonweaveai/cantilune-experimental-client-ui-org` and `@moonweaveai/cantilune-experimental-client-ui-resident` from custom profiles and mount `@moonweaveai/cantilune-experimental-client-ui-people`, `@moonweaveai/cantilune-experimental-client-ui-customize`, and `@moonweaveai/cantilune-experimental-client-ui-work` with their backing `workspace-*` packages.
2. Replace calls to `planner/*`, `orgChart/*`, `orgGovernance/*`, `automationsPage/*`, and `appCenterPage/*` Remotes with `workspace` Remote queries and actions.
3. Confirm the change by opening People, Work, Calendar, Customize, Home, and Goals in the Web or Desktop client.
