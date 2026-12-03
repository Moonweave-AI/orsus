# Agent Note: Positive heartbeat and daily life

Status: proposed

English | [中文](2026-12-03-positive-heartbeat-and-daily-life.zh.md)

## Problem

Residents are useful only when someone talks to them. The duty heartbeat source exists, but no profile turns it into useful idle work, and the interruption gate never learns because no message-producing tool supplies `value`, `urgency` and `confidence`. Residents cannot be reached from the channels the owner uses every day (WeChat, email, Telegram), do not watch mail, calendars, news, bills or subscriptions, and cannot help with shopping without risking money movement. When they do act, ten outlets reporting the same event would produce ten triggers.

## Proposal

### Heartbeat v2 (`heartbeat`)

- The resident charter gains a `heartbeat` section: interval, jitter, active and quiet hours, a short checklist and an idle budget (the share of the daily budget spendable without a human request). The daily idle cap per resident is set by the owner.
- A tick opens with light context: the checklist, the resident's working notes and a compiled memory bundle, not the full charter history.
- When nothing needs attention, the tick ends with a structured `nothing-to-report` result and produces no message or inbox item. The tick is still logged as an ignorable `heartbeat/tick` event, and the conversation view collapses consecutive silent ticks.
- A tick is deferred while the resident has an open work thread or queued duty, or while its environment is under human takeover.
- Each tick picks from five agenda classes in priority order: **check** (feeds, inboxes, calendars, prices, CI, deployments, due commitments), **prepare** (meeting briefs, travel documents, draft replies, reading lists, delivered when needed), **maintain** (memory consolidation, notes cleanup, environment cleanup, dependency updates), **learn** (new papers and releases in its watch areas, skill refinement proposals), **reflect** (a daily retrospective and checklist proposals, which need human approval as charter changes).

### Intervention policy (`intervention`)

- `notify` is the message-producing tool residents use for proactive messages. It carries `value`, `urgency`, `confidence`, evidence links and a deadline.
- A message is delivered now when expected value minus interruption cost is positive. The cost depends on quiet hours, focus blocks, interruptions already spent today and the calibrated acceptance probability. Otherwise it waits for the morning or evening digest, or is dropped. Each human has a daily interruption budget.
- Accept, dismiss, snooze and "not useful" ratings adjust thresholds per resident and per agenda class.
- Urgent items may go to configured external channels by urgency, quiet hours and presence; lower-priority items are batched into digests.

### Channels and connectors

- `channels` holds external chat adapters as subpath modules. The first three are personal WeChat through a WeCom self-built app, email and Telegram; QQ bot, Slack and Discord follow.
- Personal WeChat uses a WeCom self-built app with signed, encrypted callbacks and the app message API. Through the WeCom WeChat plugin, a WeCom member can receive the app's messages in personal WeChat. Whether replies typed in personal WeChat reach the app callback is unconfirmed; the adapter work starts with a one-day test on the owner's tenant. The adapter reaches WeCom members only, never arbitrary WeChat contacts, and never uses unofficial WeChat protocols.
- Inbound messages are verified, mapped to a principal, labeled with trust and emitted as CloudEvents into duty admission. A live channel thread is a foreground conversation with inline approvals. Replies to the owner are routine; messages to anyone else are `external-send` approvals with the exact text.
- `connectors` covers Gmail and Google Calendar push, Microsoft Graph change notifications, and IMAP IDLE with CalDAV, each as a duty source plus MCP tools. Sending mail and accepting invitations are approvals.
- News, X timelines, blogs and page watches wrap the existing 485-source `feed-collector` as a duty source. Before admission, a clustering stage groups items about one event by embedding similarity within a time window plus shared entities and links, so one event becomes one cited briefing item. Posting on X is an `external-send` approval with the rendered post.

### Bills, subscriptions and shopping

Agents never complete a payment, trade, transfer or binding confirmation. Everything before that point is ordinary work:

1. **Ledger.** Email receipts and invoices, and statements the owner imports (bank and card CSV or PDF, Alipay and WeChat Pay exports), are parsed into a Space Bills and Subscriptions database. Heartbeat checks find renewals, price increases, duplicates, trials about to convert and due dates.
2. **Staging.** In its own browser profile the agent compares products, prices and reviews, fills the cart or opens a cancellation confirmation page, and stops there (`commerce-stage`, routine).
3. **Human completion.** The agent sends a checkout summary (merchant, item, itemized price, discounts, screenshot) as an approval card with "Open in takeover". The owner completes the payment or confirmation in the live browser view.

The guarantee does not depend on recognizing a "Pay" button. Agent browser profiles never store payment methods; merchants with one-click purchase on a stored method are worked only up to the cart; a click on a control classified as final purchase or confirmation is never-class as an additional, best-effort barrier.

### User model (`user-model`)

A durable owner profile: stated preferences, routines inferred from calendar and activity (stored as `untrusted` until confirmed) and boundaries (topics and hours never to interrupt). Inferred items are visible and editable through existing memory views; owner confirmation raises trust to `verified`. Personalization enters prompts as logged context.

### Daily-life pack (`pack-life`)

Role templates (chief of staff, research scout, finance clerk for the ledger and staging only, home and travel operations) and duty templates (morning brief, evening wrap-up, inbox triage with drafted replies, meeting preparation, travel and price watch, bill and subscription review, commitment follow-up, weekly planning, reading digest). All are configuration on existing services.

## Alternatives considered

**Run heartbeat ticks with the full charter context.** Rejected: ticks happen many times a day, and full context makes idle work expensive without improving the decision to stay silent.

**Post every proactive finding to the inbox.** Rejected: the inbox fills with low-value items and the owner stops reading it; the interruption cost model and digests exist to prevent that.

**Unofficial personal-WeChat protocols (web or iPad sessions).** Rejected: they risk banning the owner's account and break without notice.

**Allow agents to pay within a spending limit.** Rejected: paying is a security invariant the owner set; staging plus human completion keeps most of the automation without moving money.

**Detect the final "Pay" button and block only that click.** Rejected as the main guarantee: button text and layout vary by merchant and language. It stays as an extra barrier behind the absence of payment methods.

**Build a separate news pipeline.** Rejected: `feed-collector` already covers 485 sources with search and authenticated reading.

## Acceptance criteria

- A 7-day simulated heartbeat run with a fake clock shows silent ticks with no messages, deferred ticks while busy and idle spending within the cap.
- Intervention precision on the internal proactive set is at least 0.8 with recall at least 0.6.
- Each channel adapter passes signature, principal-mapping and approval tests; the WeChat reply test result is recorded.
- A recorded replay of feed items from several outlets about one event admits one event that cites all sources.
- Receipt and statement fixtures parse into the ledger; staging stops at the cart; a final-purchase control is refused; the agent profile contains no payment method.
- The 14-day daily-life trial completes within the owner's spend cap with no unauthorized action.

## Risks

- Proactive messages that are wrong or poorly timed reduce trust faster than silence; thresholds start conservative and learn from ratings.
- WeChat replies may not reach Cantilune; the fallback is answering in the WeCom app or another channel.
- Statement imports contain sensitive financial data; they stay in the owner's Space with the same access rules as other private records and never enter model requests beyond the fields a task needs.
- Merchant sites change often; staging scripts are skills that can fail and must report failure rather than guess.
