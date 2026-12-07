---
description: "Browser approval UI that answers Host permission requests through the scoped interaction path."
kind: "package-reference"
---
# @moonweaveai/cantilune-client-ui-approval

English | [中文](README.zh.md)

## Summary

Browser approval presentation over the Agent-scoped Remote Event waterfall. The plugin publishes each pending request through `ctx.uiSession`, takes over the Conversation composer, optionally renders correlated Tool detail, and returns the user's decision to the waiting Host request. Use it when a browser must collect approval for a waiting Host operation.

Embedded conversations can recheck current access before answering a pending approval. Recipient-specific domain proposals render their decision in the bound Session and submit through the proposal owner.

## Table of Contents

- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

The card displays the requesting tool, a risk badge (high for command tools, medium for file edits and web access, low otherwise; the badge labels the request and changes no permission), a plain-language line saying what the tool will do, available details, and the one-time scope. Focus the approval detail region to approve with Cmd/Ctrl+Enter or reject with Escape; plain Enter approves nothing. The mounted plugin reserves both keys against editable shortcuts. Enter on the focused Reject button retains its native reject action. Pending approvals also reach other surfaces such as the Inbox through the Session pending-interaction map (`SessionStatus.pendingInteraction` with `kind: 'approval'`); `classifyApproval` shares the risk classification. After an answer, a one-line row above the composer records the decision, tool and time for the live Session until dismissed; it is not persisted, and after a reload the tool result in the transcript shows the outcome. Input controls and IME candidates keep their own keys. Keyboard and pointer actions share one pending-request lock; a withdrawn or replaced request cannot accept another answer, and an earlier failed answer cannot unlock its replacement.

<a id="model-experience"></a>
## Model Experience

None, as this package presents approval requests in the browser and registers nothing model-facing.

#### KV Cache effect

None; approval request and response rendering does not alter a model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The panel exposes transient decisions only** — it supports allow-once and reject; persistent permission policy remains owned by Host-side approval packages. Requester-supplied localized presentation copy follows the UI language without changing the audit reason or translating model-generated text.
- **Action cards.** `approvalCardOf(toolName, argumentsJson)` and `ApprovalCardView` show an egress widening diff (`egress_policy`: `add`, `remove`, `posture`), a capability install diff (`capability_request`: `domains`, `credentials`, `permissions`), an environment change diff (`environment`: `domains`, `gpus`, `image`, `snapshotId`), an external send preview (`send_email`, `send_message`, `mcp_send`, `channel_send`), a publish package summary (`campaign` with `action: package`) and a checkout summary (`checkout`, with Open in takeover). The live foreground approval panel carries no call arguments and shows no card; the Session and channel approval bars and Inbox rows of client-ui-comms do. Open in takeover is offered only where a host passes an opener, and none is wired until the takeover surface lands.


<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
