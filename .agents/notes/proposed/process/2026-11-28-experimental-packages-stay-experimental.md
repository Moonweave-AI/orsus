# Agent Note: Experimental packages stay experimental in the v7 landing

Status: proposed

English | [中文](2026-11-28-experimental-packages-stay-experimental.zh.md)

## Problem

The v7 landing changes many experimental packages, and a package that grows product features can drift into a product-support commitment without a decision.

## Proposal

The v7 landing does not graduate or reclassify any package. Experimental status is independent of how much product UI a package carries, as the [experimental status](../../../../packages/experimental/README.md#status) section defines.

## Alternatives considered

**Graduate packages that gain a product surface.** Rejected: graduation is a separate support decision.

## Acceptance criteria

No package moves out of `packages/experimental`, and the product package policy is unchanged.

## Risks

Product features keep depending on packages without a support commitment.
