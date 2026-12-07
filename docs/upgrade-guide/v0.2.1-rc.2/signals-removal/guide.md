---
kind: upgrade-guide
description: "The experimental signals package, its page and Remote methods, and the ways to create signal references and signal triggers are removed."
---

# Signals feature removed

English | [中文](guide.zh.md)

## Change

`@moonweaveai/cantilune-experimental-signals` is removed with `ctx.signals` and `ctx.replans`, so a profile row naming it cannot load. The organization system profile no longer mounts it. Nothing now ingests signals, routes them to watch duties, or files re-plan proposals.

The Web signal radar, its `signalsPage/*` Remote methods, the Home signal metric and section, the dashboard pulse signal metric, and the goal signal-risk counts are removed. The goals and dashboards plugin ignores a leftover `signals` or `storySampleLimit` key.

Dashboard writes refuse `signal-radar` cards. Reads accept a stored revision that has one and leave the card out. Revision text and history, including restored revisions, stay as stored. The next saved revision omits the card.

`bus_send` refs accept only `task` and `page`, and Space chat refuses a poster-supplied `signal` ref. Stored messages, bus envelopes, and duty triggers of kind `signal` stay readable. Nothing delivers signal events to those triggers.

The Web editor no longer creates `signal` automation triggers. A stored rule with one is listed as inactive and read-only in its trigger fields; the editor saves it only after you choose another trigger. The engine still accepts the kind and matches events that a custom `ingest` caller supplies.

The storage domains `signal`, `signal_story`, `replan_proposal`, and `signal_radar_preferences` are no longer opened. The upgrade neither reads nor deletes them.

## Migration

1. Remove every `cordis.yml`, patch, or overlay row that names `@moonweaveai/cantilune-experimental-signals`. Remove the `signals` and `storySampleLimit` keys from the goals and dashboards row. A local profile needs only `spaceId: $local`.
2. Remove code that uses `ctx.signals`, `ctx.replans`, the package's exports, or `signalsPage/*`.
3. Replace or delete automation rules and duty triggers that waited for signals.
4. Back up the four storage domains in your Host's storage backend if you need their records. Delete them only by your own decision.
5. Confirm that the profile starts, Home and Dashboards open without signal content, and a stored dashboard that had a radar card still shows its other cards.
