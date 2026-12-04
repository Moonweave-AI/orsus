---
kind: upgrade-guide
description: "Residents can no longer read a credential name that has no active grant for them; names that no grant ever named were readable before."
---

# Workforce credential default is deny

English | [中文](guide.zh.md)

## Change

Previously, a credential name with no row in the grant ledger (`workforce_credential_grant`) was readable by every resident until its first grant was issued. Now a resident reads or replaces a name only through an active grant for that exact name, or when the name appears in the new Workforce setting `credentials.residentOpenNames`. A name that no grant has ever named is denied.

The rule applies to every resident credential access: `ctx.credentials.resolve`, `readRecord`, and `modifyRecord` under a resident initiator (including its subagents and forks), and the credential gateway and git remotes of `environment-egress` for a resident-owned environment. A resident-owned environment whose Host does not mount the Workforce grant ledger is refused every credential. Calls with no initiating Agent and human member access are unchanged. `ResidentCredentialGrants.manages` is replaced by `permits(resident, credential)`.

Affected: Hosts that run residents and relied on the open default, including model provider keys read during resident turns.

## Migration

1. List the names residents use, such as `CANTILUNE_API_KEY` or `GITHUB_TOKEN`.
2. For a provider key or infrastructure reference every resident may read, add it to the `workforce` plugin row in `cordis.yml` with `config: { credentials: { residentOpenNames: [CANTILUNE_API_KEY] } }`.
3. For a secret only some residents may use, grant it with an approved `ctx.workforceCredentialGrants.install(resident, approval, ['NAME'])`.
4. If you call `manages(credential)`, call `permits(resident, credential)` instead.
5. Confirm a resident cannot resolve a never-granted name, resolves it after a grant, and loses it again after `revokeResident`. See the [workforce package reference](../../../../packages/experimental/workforce/README.md).
