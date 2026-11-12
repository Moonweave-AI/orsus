# P2-B9 enforced controls and alert attribution

The Watchdog transport, exact observed-turn cancellation, and scoped reads have separate checkpoints. The inherited freeze and clamp methods store records inside Watchdog and announce events that currently have no owner enforcing the effect. Alert notification similarly records an incident without confirming an inbox item.

Give each effect one durable owner. Resident owns freezing the exact bound thread and prevents it from opening or starting model work while frozen. Stop an observed active turn while keeping pending input. Autonomy owns the persistent L1 cap and rechecks observed Session and resident attribution at action admission. Verified human editors of the resident's persona page can lift the restriction through its owner. Watchdog cannot lift it.

Human Inbox accepts an attributed system alert for the Watchdog incident id. Resident incidents use current authorized charter escalation recipients. A Host-wide incident uses explicitly configured authorized operators. Incident delivery is idempotent and a retry cannot duplicate its inbox item. Keep the incident if delivery fails and report it as pending. A control acknowledges success only after its owner confirms durable enforcement or delivery.

Acceptance covers concurrent control or revocation, stale observations, pending input retention, restart and plugin loss, and a real unread alert for an authorized human. Budget enforcement remains dependent on actual measurement-time cost records.

The owner approved this scope on 2026-11-10.
