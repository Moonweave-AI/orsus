---
kind: upgrade-guide
description: "Workforce offboarding freezes admissions for residents left in offboarding and stores credential grants in a new domain."
---

# Workforce offboarding restart and credential grants

English | [中文](guide.zh.md)

## Change

A Host that stopped after the workforce record entered `offboarding` and before the resident admission freeze could restart with that resident still able to open threads. On startup the offboarding host now pauses duties and freezes admissions for every resident whose workforce record is still `offboarding`, and it does so before `ctx.workforceOffboardingHost` is published.

Until that reconciliation ends, resident thread opens and duty deliveries are refused, and afterwards a resident whose workforce record is `offboarding` or `archived` stays refused: `ctx.residents.openThread` rejects with `ResidentAdmissionDenied`, and `ctx.duties.deliver` drops the event with reason `lifecycle`. Resident credential reads and record replacements consult the same grant ledger for the names it manages. A name is managed once any ledger row for it exists; a resident then needs an active grant for that exact name, and a revoked grant never authorizes. Before this change no check applied, and names with no ledger row (provider API keys) and residents hired earlier without rows keep that access. Calls outside an initiating Agent are not gated.

A custom `CredentialProvider` subclass must now implement the protected `resolveCredential`, `readCredentialRecord`, and `modifyCredentialRecord` instead of overriding `resolve`, `readRecord`, and `modifyRecord`.

Rehire through the shipped role assembler restores the resident from the latest charter. Credential grants for a resident are stored in the new domain `workforce_credential_grant`. Offboarding marks those grants revoked. A later rehire installs only the credential names on the new approval, each under a new id. A revoked id stays revoked. Shared provider secrets stay stored.

## Migration

1. Restart the Host. No file edit is required; the new domain is created when the offboarding host opens.
2. If you subclass `CredentialProvider`, rename the three overrides to the protected `resolveCredential`, `readCredentialRecord`, and `modifyCredentialRecord` methods.
3. Confirm a resident left in `offboarding` cannot open a thread, and that a rehire approval reaches `assembly` with only the credential names on that approval.
4. See the [workforce package reference](../../../../packages/experimental/workforce/README.md).
