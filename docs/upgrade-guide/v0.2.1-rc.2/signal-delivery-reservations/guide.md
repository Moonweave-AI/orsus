---
kind: upgrade-guide
description: "Uncertain signal deliveries retain reservations and require manual review instead of automatic retries."
---
# Signal delivery reservations

English | [中文](guide.zh.md)

## Change

Signals previously retried failed deliveries on re-ingest or restart, which could repeat a brief already delivered. Signals now reserves each retained story/duty pair before admission. Definite rejection or quiet-hours deferral releases the reservation. Exceptions and interrupted admissions keep it, so a brief may be lost rather than repeated.

## Migration

1. Update callers that rely on automatic retries after exceptions to inspect `routeFailures`. Check the duty ledger and work Session before deciding on manual recovery.
2. Confirm that duplicate ingest and `recover()` leave reserved `routedDuties` unchanged. Quiet-hours deferrals remain unreserved and are retried by Signals after the window or restart.
