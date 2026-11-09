# Removed AI members and automatic comment replies

[Space membership removal](../../../../../packages/workspace/space/src/index.ts) marks the membership removed and retains the Agent record. Comment mention resolution accepts an active Agent even when that membership is removed. The [reply bridge](../../../../../packages/api/space-controller/src/reply.ts) rechecks Agent status and the author's current access, so the shipped path can enqueue a reply after removal. The local reproduction verified the pending comment and stopped before a model call.

The owner approved revoking reply authority on removal. Exclude explicitly removed Agents from both selected and textual automatic mentions. Recheck the same authority before enqueueing the reply and before persisting it. An already pending reply should reach a visible failed state when the check refuses it. Preserve comment and Session history, and keep Agent archival a separate operation. Inspect legacy Agent records without roster rows before changing how they resolve.

The change owns the Space Registry, reply bridge and the Host-only path for creating an owned Session. Serialize any shared source changes with the existing coverage and connection authentication work. Use a scripted local reply fixture to verify that removal before dispatch prevents a model request, and removal after dispatch prevents reply publication.

Automatic Session title requests can include the same comment content. Apply the removal check to those requests for mention Sessions. The reply bridge owns the fresh Agent handle so controller teardown can stop the exact Agent and dispose its live Session while the guard is still installed. Session disposal cancels pending title work. The durable Session remains available for ordinary history and resume.
