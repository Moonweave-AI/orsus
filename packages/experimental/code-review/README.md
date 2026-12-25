---
description: "Code review over connected Forgejo, Gitea, GitLab, and GitHub servers and over local branches: one list, differences and line comments, verdicts, approval-gated agent changes, and merging."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-code-review

English | [中文](README.zh.md)

## Summary

A member reviews pull requests from connected code servers and branches of the Space's repositories in one list, reads the changes, comments on lines, gives a verdict, and merges. An agent can do the same through five tools, and every change it makes waits for a person to approve the exact content. Local branches work without any code server.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Choose this package when changes are reviewed inside Orsus, by people or by agents. Without `ctx.integrations` it serves local branches only.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-code-review'
```

It needs `storageDomain`, `subprocess`, `spaceRegistry`, `workspaceRegistry`, and `tools`. `integrations` adds code servers, `verifiedSpaceMember` adds the Remote namespace `codeReview`, and `sessionController` with `agents` adds starting a Session about a review.

| Field | Default | Meaning |
|---|---|---|
| `cacheSeconds`, `pageSize`, `listLimit` | `30`, `30`, `50` | Reuse of a source's list, rows of a page, and rows read from one source. |
| `maxDiffLines`, `maxFiles` | `4000`, `100` | Longest file difference and most files of one review. |
| `teamRepositories` | `10` | Repositories read for the team group on GitHub and GitLab. |
| `baseBranches`, `maxBranches` | `main, master`, `50` | Base candidates and most local branches of one repository. |
| `gitCommand`, `gitTimeoutMs`, `gitOutputBytes` | `git`, `30000`, `8388608` | Git executable and bounds of one command. |
| `maxBodyChars`, `readChars`, `approvalChars` | `65536`, `60000`, `20000` | Longest comment, tool read result, and approval text. |

### Sources

| Source | Cannot do |
|---|---|
| Local branches | Comment on a range, rebase. Merging needs Git 2.38 or newer. |
| Forgejo, Gitea | Reply to or resolve a thread, comment on a range. |
| GitLab | Request changes, comment on a range. |
| GitHub | Resolve a thread on GitHub Enterprise. |

An ability that is off carries its reason in English and Chinese. A server account also loses abilities by its permissions in the repository.

### Tools

| Tool | Approval | Purpose |
|---|---|---|
| `review_list` | none | List reviews in the groups needs your review, yours, and your team. |
| `review_read` | none | Read one review with line numbers. |
| `review_comment` | `external-send`, exact text shown | Comment, comment on a line, or reply. |
| `review_submit` | `external-send`, exact verdict shown | Approve, request changes, or comment. |
| `review_merge` | `publish`, method, branches, and commit shown | Merge. |

<a id="understand-the-implementation"></a>
## Understand the implementation

**Providers.** `ctx.codeReview.registerProvider` adds a provider whose sources are resolved for each actor. A source that fails adds a notice to the list and leaves the other rows.

**Who sees what.** A member sees the local branches of the Space's mounted projects that the Space lets them authorize. A tool call reaches only the mounted project that holds the Session's directory. Server sources are the connections the actor may use.

**Local merge.** Git computes the merged tree without a working tree, so a conflict changes nothing and is reported with its files. When the base branch is checked out, that checkout must have no uncommitted changes and is fast-forwarded; otherwise only the branch ref moves. Hooks and configured merge drivers do not run.

**Moved branches.** Verdicts and merges carry the head commit the reader saw and are refused when the branch has moved.

**Approval.** The `tools/pre-execute` gate records a digest of the content it shows. The tool body builds the content again and refuses when it differs or no approval was recorded. An operation the member blocked for a connection is denied. A member's own call over the Remote namespace is their consent.

**Records.** The `code_review` storage domain keeps threads, verdicts, reviewers, labels, and linked Sessions of local branches.

<a id="model-experience"></a>
## Model Experience

### Read tools

#### What the model sees

`review_list` returns titles, authors, and branches as JSON. `review_read` returns the description, checks, activity, threads, and differences with old and new line numbers, cut at `readChars`. Results are marked untrusted when the taint service is present.

#### Token effect

Five fixed tool descriptions while mounted. A read can add up to `readChars` characters, which stay in history until compaction.

#### KV Cache effect

Unchanged tool descriptions keep their request prefix. Results append after earlier history.

### Approval-gated tools

#### What the model sees

After approval the result is one confirmation line. A denial, content that changed after approval, or a refusal of the server reaches the model as the tool error.

#### Token effect

Each call appends its arguments and one short result or error.

#### KV Cache effect

Unchanged tool descriptions keep their request prefix. Results append after earlier history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Not tried against live servers** — the server providers are tested against a local HTTP double; several response fields come from product knowledge rather than a checked reference.
- **Bounded lists** — one source returns at most `listLimit` rows, and long discussions are cut.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
