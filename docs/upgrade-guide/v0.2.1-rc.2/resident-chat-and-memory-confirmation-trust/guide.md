---
kind: upgrade-guide
description: "Chat message sources need a verified `trust` to count as owner input, and memory confirmations follow approver rules."
---

# Chat input and memory confirmations fail closed

English | [中文](guide.zh.md)

## Change

A `chat` message source written by a human author lifted a resident turn to `verified` unless it said `untrusted`, so a direct message from any Space member acted as an owner prompt. The service that delivers the message now stamps `trust` on the source. A `human:` author counts as `verified` only with `trust: 'verified'` (active owner of the Space), and an `agent:` author counts as `internal` only with `trust: 'internal'` (active resident). Sources without `trust` are `untrusted` and are not local-owner prompts. `Duty` rewrites the stamp on direct messages from its own owner check.

Memory recalled for an idle resident thread is logged with source `memory-recall` instead of `user`. It is `internal`, or `untrusted` when any recalled fact is untrusted, and never owner input.

A `memory-confirmation` proposal follows the same approver rule and urgency screening as an `approval`. `requestMemoryConfirmation` rejects with `memory-confirmation-unavailable` while no handler is registered, and applying an approved item without a handler fails with `memory-confirmation-unhandled`. `confirmFact` rejects an invalid `at` or a fact with a scheduled end with `MEMORY_INVALID_REQUEST`.

Hosts that write `chat` sources themselves, tests that assert them, and code that reads recalled-memory messages as `user` sources are affected.

## Migration

1. Where Host code builds a `chat` source outside `SpaceChat`, pass `trust` to `chatSource(message, trust)` from the standing you verified.
2. Update expected sources in tests: `trust: 'verified'` for owner direct messages, `'untrusted'` for other members.
3. Match recalled-memory messages by `source.kind === 'memory-recall'`.
4. Mount `tool-memory` (which registers the confirmation handler) before posting confirmations, and post only memory confirmations whose approvers are acceptable under the inbox approver rule.
5. Confirm with the `duty` and `space-chat` direct-message tests: a non-owner direct message reaches the thread with `trust: 'untrusted'`.
