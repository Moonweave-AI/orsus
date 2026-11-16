---
description: "Host controller for resident profiles, memory corrections, and charter draft proposals authorized by Space peer bindings."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-resident-profile-controller

English | [中文](README.zh.md)

## Summary

Host controller exposing remote RPC endpoints under the `residentProfile` namespace. It authenticates human callers through Space member peer bindings, verifies persona page grants, returns resident profiles and current facts, enables human-attributed fact corrections, and stages draft charter revisions.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Mount it in a Host profile that includes Space registry, resident runtime, memory store, and Space peer authentication.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-resident-profile-controller'
```

Call the endpoints through Typert Remote RPC using a client connection bound to an active Space member peer.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals</summary>

The [controller](src/index.ts) verifies caller identity using `verifiedSpaceMember(invocation.peer)` from `@moonweaveai/dsh-experimental-space-peer-auth`; on a Host that accepts only loopback authorities that call answers with the Space's single human owner member, and a remote Host requires the explicit Space sign-in. Each method accepts an exact set of request fields; any other field, including `actor` or `principal` equal to the caller, is rejected with `gateway/bad-request` after authentication and before the resident lookup. An unknown resident and a resident whose persona page is in another Space return the same `resident-profile/not-found` error. `listFacts` takes `limit` from 1 to 100 (default 20) and rejects other values; `reason` must be non-empty and at most 500 characters. The controller verifies that the resident's persona page belongs to the caller's Space, that the caller is an active human Space member, and that the member holds the required page action (`'read'` for profile and facts; `'write'` for fact correction and charter drafting).

Memory corrections enforce resident ownership and active intervals in SQLite, rejecting foreign or invalid facts with a uniform `resident-profile/fact-not-found` error. Charter drafts stage a revision record with `state: 'draft'` without modifying the active charter revision.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Space peer auth](../space-peer-auth/README.md) for Space-authenticated peer bindings.
- [Resident](../resident/README.md) for resident provisioning, charter management, and thread state.
- [Memory](../memory/README.md) for memory fact queries and invalidation.

<a id="model-experience"></a>
## Model Experience

None, as the controller serves human profile requests over Remote RPC and registers no model tools or prompts.

#### KV Cache effect

The model request prefix stays unchanged until a resident turn recalls a corrected fact or reads an updated charter.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Fact correction is currently limited to marking facts invalid; superseding fact creation is handled by subsequent resident memory turns.
- Draft charter revisions require human review and approval before activation; a draft stays inert until approved (P2 routes it to the human inbox). A draft patch may change `personaPage`, which takes effect only on approval.
- The persona-page grant is checked once at the start of each call. A revocation that races a `draftCharter` write is not caught, and the draft is stored.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers</summary>

None.

</details>
