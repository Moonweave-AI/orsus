# Agent Note: Routine undo through stored inverse commands

Status: proposed

English | [中文](2026-11-28-inverse-command-undo.zh.md)

## Problem

Members expect to undo routine operations, but each surface would otherwise implement its own undo and could overwrite a later change.

## Proposal

A routine operation stores an inverse command with its activity row. Undo runs that command through the same native command path as the original. If the revision has changed since the operation, undo refuses with "changed since". Decided approvals are excluded and follow the [approver rules](../feature/2026-11-28-approver-rules-and-allowances.md).

## Alternatives considered

**Snapshot and restore the whole entity.** Rejected: it discards concurrent edits.

**Per-surface undo stacks.** Rejected: other surfaces would not see the undo.

## Acceptance criteria

Undo of a routine operation runs its stored inverse and reaches every surface. A stale revision is refused with "changed since".

## Risks

Operations without a natural inverse are not undoable and show no undo control.
