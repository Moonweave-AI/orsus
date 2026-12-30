---
description: "Web Plugins, app, Automations, and Settings pages: connected apps, plugins, MCP servers, skills, agent autonomy, allowances, and credential references."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-customize

English | [中文](README.zh.md)

## Summary

This package is a Web Client plugin that adds a Plugins page and an Automations page, plus Space, agent, app, and credential settings. Plugins has the tabs Apps, MCP, Plugins, and Skills, opens a full page for each app, MCP server, plugin, or skill, and connects accounts of apps including Google Colab, WeChat and QQ. The settings manage the Space and its members and agents, the rules shared by connected apps, default and per-agent autonomy, allowances, and credential references.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Enable the package in a Web profile that mounts the workspace domain and the `workspace-people` Host plugin; the organization profile does. The Plugins panel uses the id `customize` and the Automations panel `automations`. Settings gain the `workspace`, `agents`, `apps`, and `credentials` sections. All of them wait for a signed-in Space member. With the [`integrations`](../integrations/README.md) Host plugin the Apps tab lists connectable apps; without it the tab lists MCP servers and their templates.

| Page | Reads | Runs |
|---|---|---|
| Plugins | `plugin` (plugins and MCP servers), `skill`, `person`, and the `integrations` Remote | `setPluginEnabled`, `installPlugin`, `testConnector`, `inspectExtensionSource`, `installExtensionFromSource`, `importMcpServersJson`, `removePlugin`, `reauthConnector`, `createSkill`, `updateSkill`, `assignSkill`, `deleteSkill`, `restoreSkill`; `integrations` connect, check, update, disconnect, sign-in, read, webhook, settings |
| Automations | `schedule`, `automation`, `project`, `person` | `createAutomation`, `createSchedule`, `runNow`, `testAutomation`, `createWebhookSecret`, `setAutomationOn`, `setSchedulePaused`, `updateSchedule`, `updateAutomation`, `duplicateSchedule`, `duplicateAutomation`, `deleteSchedule`, `deleteAutomation` |
| Settings | `space`, `credential`, `allowance`, `person`, `plugin` | `renameSpace`, `deleteSpace`, `inviteMember`, `removeMember`, `setMemberRole`, `createAgent`, `retireAgent`, `restoreAgent`, `createCredential`, `rotateCredential`, `deleteCredential`, `setAutonomy`, `setDefaultAutonomy`, `setAgentEnvironment`, `revokeAllowance` |

Turning a plugin on from the plugin list shows that bundle's first-use guidance when it registers `plugins.bundle.activation`; the guidance's details action opens the plugin's page on the settings tab, or on the overview when the page has nothing to configure. A plugin page's settings tab holds the entries registered in [`plugins.item`, `plugins.bundle.config`, and `plugins.row.config`](../../client/ui-plugin-manager/README.md#use-this-package). The page also draws `plugins.detail.badge` beside the title, `plugins.detail.actions` in the head, and `plugins.detail.section` on the overview, and the Add menu starts with the `plugins.add.actions` entries. Each running component listed on the overview has a settings control that opens the `plugins.detail.section` entries for that component; `ui-plugin-manager` contributes the form built from the component's configuration schema.

A refusal shows its reason in a notice, a reversible change offers Undo, and a change that needs an approval says it went to the Inbox. For capability installs, `CAPABILITY_APPROVAL_REQUIRED`, `CAPABILITY_DIGEST_MISMATCH`, and `CAPABILITY_SCOPE_DENIED` map to localized recovery copy with pending draft references, Inbox navigation links, and retry, re-inspect, or rollback actions without calling `setPluginEnabled`. An install that pnpm stops because packages want to run install scripts opens a dialog that lists those packages; **Allow these scripts and retry** repeats the install with their names in `approvedBuilds`.

Raising the workspace default, one agent, or every agent to Full access first asks for a risk acknowledgement; cancelling keeps the previous modes, and lowering a mode applies at once.

Apps are grouped by function. Each detail page starts at the top and Back restores the tab’s position. A template opens setup for that server. Unconnected servers show when tools become available.

When a Windows host offers local QQ and WeChat access, Connect enables background updates and leaves automatic sending off. The dialog distinguishes waiting for notifications, preview-only access and a failed watch.

`#/plugins` and `#/plugins/<app>` show apps, `#/plugins/mcp[/<id>]` MCP servers and curated templates, `#/plugins/plugins[/<id>]` plugins, and `#/plugins/skills[/<id>]` skills; every `#/customize…` address leads to the matching one. The Plugins list leaves out the local messages bundle; the WeChat and QQ app pages open its settings. Connection rows show separate verified states (connected with last successful check or call time, signed in yet unreachable with Retry and a plain reason, sign-in expired, signed in yet unverified, and not connected) and never turn green on a stored token alone. An app page lists requests to try, the app's live views when its definition has a presentation, what agents may do (scope and Allow, Ask, or Block per operation), accounts, changes that start automations, recent use, and facts. Allow for an operation that sends or deletes is confirmed once more, and disconnecting names what is deleted. Sign-in values stay in the connect dialog only until the Host has stored them. On the Automations page the detail panel docks beside the list and stacks below it at narrow widths; `N` creates, `J` and `K` step through the list, and `Escape` closes the panel.

With no rules, the Automations panel offers agent drafting, templates and manual setup. Rule filters and bulk actions appear once a rule exists. The panel keeps the open editor, unsubmitted description and edits per Space and member across navigation and reloads in the same tab. Tab storage holds up to eight scopes, eight edited rules per scope and 131,072 characters per scope. Larger drafts remain in memory with a warning. Saving or discarding clears the draft. Leaving cancels pending drafting, and returning to a template does not start another model turn. **Preview steps** checks the draft without sending it. **Turn on** publishes the rule. Open the saved rule to run it immediately, check run history, or pause it. New agent steps default to 65,536 tokens per run. Edit the step to change that limit, including for earlier rules with smaller budgets. Run history links completed notifications to the Inbox and newly created pages to their documents. If an agent is unavailable, its stored identifier stays hidden.

The rule page shows one permission choice for a rule with an agent step, in the words chat uses: "Ask for approval", "Approve for me" (the default), and "Full access". A reply draft offers none.

For a member whose Space role is guest, Automations offers no new rule, run, edit, or pause control, and the rule switches are disabled. The other Customize pages say why nothing can be changed: their switches and their install, connect, reauthorize, remove, edit and delete controls are off, and no add, import or export entry is offered.

Below the automations, **Session reminders** lists the reminders that agents and members set for Sessions with the Schedule tools: who set each one, its next delivery time, its Session, and its state. **Open session** opens that Session, and deleting asks first because the reminder and its saved deliveries are removed. A reminder that waits for approval is discarded rather than deleted. The list follows changes as they happen, offers **Retry** when it cannot be read, and is absent while no reminder exists and for a caller the Host does not let read the Schedule service, such as a Space member who is not the owner. A guest sees it without delete controls.

A change a person starts takes the earlier notice and its Undo away at once. A plugin, connector, or skill switch ignores clicks while its change is running. A plugin that failed to load shows, per refusal code, what happened and what to do; its page adds the code and the Host report.

For Answer questions and agent drafts proposed for group messages, select an Orsus group and an agent in it. The editor requires your selection even when a model suggests a group. After a person posts, review the draft in the automation work session and reply manually to the original message. The rule does not send a reply.

-----

<a id="understand-the-implementation"></a>

When an app requires confirmation for every call, its operation menu offers **Ask** and **Block** only. A previously allowed operation shows **Ask**.

Open **Skills** on an installed plugin to count and read visible bundled instructions. Each entry matches the plugin package or a declared module. Expanding another skill closes the previous one. If instructions are unavailable, close the notice to return to the skill.

## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| File | Role |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | Registers the panels, settings sections, sidebar entries, breadcrumbs, and `ctx.pluginNavigation` |
| [`src/client/controller.ts`](src/client/controller.ts) | Customize model and commands over the store |
| [`src/client/directory/shared-directory.ts`](src/client/directory/shared-directory.ts) | One `integrations.directory` read shared by all parts of the plugin, kept while the Host reports changes |
| [`src/client/settings-controller.ts`](src/client/settings-controller.ts) | Settings model and commands over the store |
| [`src/client/Customize.tsx`](src/client/Customize.tsx) | Plugins page: tabs, search, filters, routes, and dialogs |
| [`src/client/directory/`](src/client/directory) | Apps tab, app page, connect dialog, Settings › Apps, and the `integrations` data source |
| [`src/client/Settings.tsx`](src/client/Settings.tsx) | Space, Agents, and credential settings |
| [`src/client/PluginPage.tsx`](src/client/PluginPage.tsx) | Plugin detail page |
| [`src/client/Automations.tsx`](src/client/Automations.tsx) | Automations page |
| [`src/client/automations/`](src/client/automations) | Create page with templates and agent drafts, rule page, run history, and webhook secret |
| [`src/client/reminders.ts`](src/client/reminders.ts) | Session reminders read from the Schedule Remote |
| [`src/client/BrandAppMark.tsx`](src/client/BrandAppMark.tsx) | App logos: drawings from `brand-artwork.json` and `brand-ink-marks.tsx`, else the `AppMark` of `client-ui-primitives` |
| [`src/client/InternetInstallDialog.tsx`](src/client/InternetInstallDialog.tsx) | Add-from-internet and add-marketplace dialogs |
| [`src/client/types.ts`](src/client/types.ts) | Entity types merged into `WorkspaceKinds` |
| [`src/client/locales.ts`](src/client/locales.ts) | English and Chinese copy |

The `mark` of an app or catalogue entry names its logo. A logo that `simple-icons` lacks is an own vector drawing after the maker's published logo, on a 24-unit grid without text elements, scripts, or outside links. Logos that are black in the original take the text colour, so they stay visible in dark mode. A standard without a logo keeps a `generic:*` symbol. The logos identify the products and belong to their owners.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Workspace store](../client-workspace-store/README.md) — the cache and action API these pages use.
- [People kinds](../workspace-people/README.md) — the Host kinds and actions behind the pages.
- [Experimental packages](../README.md) — incubation status and publication policy.

-----

<a id="model-experience"></a>
## Model Experience

None, as this browser plugin registers no model-facing input.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Install progress** — an install shows no live output and cannot be cancelled.
- **Build scripts** — an install that needs approval of dependency build scripts is refused, and the page offers no way to approve them.
- **No manual refresh or registry choice** — a loaded list has no refresh control, and no install offers a choice of npm registry.
- **Restart notice** — a profile that applies a change only at the next start gets no notice.
- **Unavailable selections** — a selected bundle that neither the profile nor the installation holds is not in the Installed view.
- **Undrawn plugin slot** — the page draws no `plugins.tab` entry.
- **Agent access** — a plugin page lists the agents that use it and has no per-agent access control.
- **Marketplace filters** — marketplace results filter by type, source, category, and installed state, not by capability, permission, or featured status.
- **Connect check** — the connect dialog has no check that stores nothing; **Connect** checks and then stores.
- **Browser sign-in again** — a new browser sign-in may add an account instead of renewing the existing one.
- **Credential secrets** — a credential reference is added here, and the secret is entered in the provider settings.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
