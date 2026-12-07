---
description: "Workforce: resident admission and resident credential grants over stored lifecycle records, access revocation with restart reconciliation, and read access to those records."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-workforce

English | [中文](README.zh.md)

## Summary

This package enforces three rules for residents. A stored lifecycle record that is not finished or has ended refuses outside work. A resident reads a managed credential only through an active grant. Removing a resident's access is replayed after a restart. `ctx.workforce` reads the stored records and writes nothing. When configured, `ctx.workforceProbation` runs a candidate's evaluation work in a fresh ephemeral environment and destroys it afterwards. The package has no hiring, scorecard, trial, template, or offboarding process, and it does not advance a stored record.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Mount it in every composition that mounts residents. It is the owner that refuses residents whose stored record denies a use, including while other packages offer them handoffs or messages.

### Minimal configuration

```yaml
- name: '@moonweaveai/cantilune-experimental-workforce'
```

The plugin needs `storageDomain` and `residents`. Its settings are `probation`, which is off by default, and `credentials.residentOpenNames`, which is empty by default. A `config` block with other keys loads; the plugin logs a warning that names them and ignores them.

```yaml
- name: '@moonweaveai/cantilune-experimental-environment'
- name: '@moonweaveai/cantilune-experimental-workforce'
  config:
    probation:
      enabled: true
      providers: ['docker']
      image: 'registry.example/env-core@sha256:<64 hex digits>'
```

| `probation` key | Default | Meaning |
|---|---|---|
| `enabled` | `false` | Mounts `ctx.workforceProbation`. Load fails when `ctx.environments` is not mounted before Workforce. |
| `providers` | the providers of `ctx.environments` | Isolated provider kinds in preference order. `host`, an empty list, and repeated kinds fail at load. |
| `image` | the default image of `ctx.environments` | Digest-pinned image of the candidate's environment. |
| `network` | `disabled` | Egress posture of the candidate's environment: `disabled`, `strict`, or `balanced`. |
| `workspacePath` | `/workspace` | Absolute POSIX path where the candidate's `workspace` volume is mounted. |
| `runTimeoutSeconds` | `3600` | Seconds one run may last, counted from the start of provisioning. |

| `credentials` key | Default | Meaning |
|---|---|---|
| `residentOpenNames` | `[]` | Credential names residents read without a grant, such as model provider keys and infrastructure references. Every other name is denied until an active grant exists. |
| `allowConfiguredLlmProviders` | `true` | Allow active residents to resolve credentials declared by mounted `llm` provider routes during host-side inference; egress checks still require explicit grants or `residentOpenNames`. |

### Services

| Service | Purpose |
|---|---|
| `ctx.workforce` | `record`, `records`, and `assembling` over the stored rows. |
| `ctx.workforceAdmission` | `refusal(resident, use)` for `thread` and `assignment` uses. |
| `ctx.workforceCredentialGrants` | Issues, checks, and revokes resident credential grants. |
| `ctx.residentRevocation` | Removes a resident's access. Present only while its owning services are mounted. |
| `ctx.workforceProbation` | `run(resident, work, signal?)` runs evaluation work in a fresh ephemeral environment. Present only with `probation.enabled` and `ctx.environments`. |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

**Admission.** The plugin registers `ctx.workforceAdmission` as a resident admission precondition, and as duty lifecycle admission when duties are mounted. A `thread` use covers the resident's own threads and duties. An `assignment` use covers work another party gives the resident.

| Stored state | `thread` | `assignment` |
|---|---|---|
| `active`, `improvement`, `dormant` | allowed | allowed |
| `requisition`, `assembly`, `probation` | allowed | refused |
| `rejected`, `offboarding`, `archived` | refused | refused |

A resident with no record is allowed, except that outside work is refused when an unfinished stored assembly created the resident's persona page. No code in this package changes a record, so a refusing state stays refusing. The archive action of the [resident profile controller](../resident-profile-controller/README.md) archives the resident itself, including one whose offboarding record is unfinished.

**Credential grants.** The ledger lives in domain `workforce_credential_grant`. A resident reads a credential name only through an active grant for that exact name, or when the name is in `credentials.residentOpenNames`; a name that no grant has ever named is denied, and a revoked grant authorizes nothing. `ResidentCredentialGrants.permits` applies this rule for the credential provider and for the resident credential gateway of [environment-egress](../environment-egress/README.md). Callers with no initiating Agent are not restricted. A subagent or fork of a resident Session is checked as that resident. Every credential is refused to residents while reconciliation runs.

**Revocation and reconciliation.** `revoke` removes credential grants, bus participation, pending Inbox approvals, charter scopes, Space page grants, and Space membership, in that order. Each step is replayable. At startup, every stored `offboarding` record pauses the resident's duties and restores its admission fence under the stored human approval. Admission refuses every resident until that pass succeeds. A failure, including a record without a human approval, is logged, leaves every resident refused, and leaves `ctx.residentRevocation` unpublished.

**Probation runs.** `run` accepts only a candidate whose stored record is in `probation`; any other state fails with `PROBATION_NOT_ACTIVE` before an environment exists. It resolves the settings into an environment request, provisions an environment owned by the run id through `openEphemeral` of the [environment package](../environment/README.md), leases it, and calls `work` with the run id, the environment record, the lease, and an abort signal. When `work` returns, throws, times out, or is cancelled, the run releases the lease and destroys the environment without keeping its volumes before `run` settles. The signal aborts at `runTimeoutSeconds`, on caller cancellation, and when the plugin unloads; `work` must stop when it aborts. A run that ends past the limit fails with `PROBATION_TIMEOUT`. An environment that cannot be destroyed fails the run with `PROBATION_ENVIRONMENT_NOT_DESTROYED` and the environment id, with the work's own failure in `cause`; the environment service destroys it the next time its provider registers. Unloading the plugin cancels active runs and waits for their environments to be destroyed. The spawner does not run evaluation tasks, score them, or change the stored record.

**Stored data.** Domains `workforce_record` and `role_template` keep their names and versions, and every table stays declared so committed rows are preserved. The package reads the `records`, `assemblies`, and `assembly_progress` tables and does not rewrite them.

**Open requests.** When the Inbox is mounted, the plugin expires open decision requests whose trigger starts with `workforce:`. Stored requisitions are unchanged. If expiry fails, the error is logged; no charter resolver accepts a decision on these requests.

<a id="further-exploration"></a>
## Further Exploration

- [Workforce subsystem](../../../docs/subsystems/workforce.md) lists the types and the generated Cordis API.
- [Resident](../resident/README.md) owns provisioning, archive, and admission preconditions.
- [Human inbox](../human-inbox/README.md) expires the retired requests.
- [Credentials](../../credentials/credentials/README.md) applies the access grant.
- [Environment](../environment/README.md) provides the ephemeral environments that probation runs use.

<a id="model-experience"></a>
## Model Experience

### Refused resident credential reads

#### What the model sees

The package registers no tool declaration, prompt section, or message. When the initiating Agent acts for a resident and the grant ledger refuses a credential, `ctx.credentials.resolve` and `readRecord` return `undefined` without reading the store, and `modifyRecord` throws `CredentialAccessDenied`. The tool that requested the credential owns the result text the model reads. An admission refusal returns to the caller of the refused operation.

#### Token effect

The package adds no tokens of its own. A result that the requesting tool returns after a refused `ctx.credentials` call counts like any other tool result.

#### KV Cache effect

The package changes no request prefix. A tool result after a refusal is appended after the existing history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- No process advances a stored `requisition`, `assembly`, `probation`, or `offboarding` record. Its refusal ends only when the resident is archived, and archive refuses every use. The probation spawner leaves the record unchanged.
- No shipped caller runs the probation spawner: nothing in the repository schedules evaluation tasks or decides a verdict.
- When the whole context unloads at once, the environment service can close before a run destroys its environment. The run then fails with `PROBATION_ENVIRONMENT_NOT_DESTROYED`, and the environment is destroyed at the next start.
- No shipped caller issues a new credential grant. Existing grants stay enforced and can be revoked.
- Archiving a half-offboarded resident does not perform its stored handoffs or knowledge draft.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

No composition that offers agent-to-agent handoffs may drop this plugin while no other mounted owner applies the stored-record refusals.

</details>
