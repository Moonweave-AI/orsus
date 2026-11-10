# Inbox state and audit atomicity

A transaction cannot span inbox_item and inbox_audit. The inherited audit-first write can survive a failed item write, leaving a false audit trail. No released inbox records or committed consumers exist.

Place item state and append-only inbox_audit in one physical inbox_item domain. Retain both logical tables and commit each action atomically, with recipient checks, concurrent decision tests and retry coverage.

The owner approved this scope on 2026-11-10. Each package still requires its implementation and review checks.
