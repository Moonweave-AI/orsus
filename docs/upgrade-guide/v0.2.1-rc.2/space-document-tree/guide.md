---
kind: upgrade-guide
description: "The Space sidebar becomes one document and database tree, and the space.sidebar.children slot and the pages and databases destinations are removed."
---

# Space sidebar becomes a document and database tree

English | [中文](guide.zh.md)

## Change

The Space section of the sidebar is now one tree of documents and databases with one level of child pages, row-level creation and a Trash row. Its page menu is removed, together with the Agents, Channels, Members and All pages entries. The all-pages and database directory screens are removed. Space Home lists documents and databases with one title search, defines new databases in place, and opens full-text search, Tasks, Inbox, templates, external pages, project linking, linked files and help from its **More** menu. Member invitations, roles and sign-in move to **Manage members** in Space settings. Database rows open in the shell side peek instead of a page-owned sheet. The shell breadcrumb bar replaces the page breadcrumb and the workspace return bar.

For plugins, the `space.sidebar.children` slot is removed. `uiSpaceNavigateSetup` and `uiSpaceOpenPage` are unchanged. The experimental organization client no longer adds Agents and Channels entries to the Space tree; its sidebar navigation entries remain.

## Migration

1. Remove any `ctx.slots.register({ name: 'space.sidebar.children', ... })` registration. Register the destination as a `sidebar.panellist` entry with its main panel instead; the Space tree accepts no contributions.
2. Open invitations, roles and sign-in from the Space switcher: choose **Space settings**, then **Manage members**.
3. Open agent pages through **Space overview**, **More**, **Search pages**, or from a project in Projects & tasks.
4. Update browser automation that opened the Space tree's **Page menu** to use these commands.
5. Confirm the migration: the plugin loads without a slot error, the Space tree lists your documents and databases, and **Manage members** opens the member directory.
