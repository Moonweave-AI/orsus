---
kind: upgrade-guide
description: "Workforce offboarding freezes admissions for residents left in offboarding and stores credential grants in a new domain."
---

# Workforce offboarding restart and credential grants

English | [中文](guide.zh.md)

## Change

A Host that stopped after the workforce record entered `offboarding` and before the resident admission freeze could restart with that resident still able to open threads. On startup the offboarding host now pauses duties and freezes admissions for every resident whose workforce record is still `offboarding`, and it does so before `ctx.workforceOffboardingHost` is published.

Rehire through the shipped role assembler restores the resident from the latest charter. Credential grants for a resident are stored in the new domain `workforce_credential_grant`. Offboarding marks those grants revoked. A later rehire installs only the credential names on the new approval, each under a new id. A revoked id stays revoked. Shared provider secrets stay stored.

## Migration

1. Restart the Host. No file edit is required; the new domain is created when the offboarding host opens.
2. Confirm a resident left in `offboarding` cannot open a thread, and that a rehire approval reaches `assembly` with only the credential names on that approval.
3. See the [workforce package reference](../../../../packages/experimental/workforce/README.md).
