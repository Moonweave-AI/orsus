---
description: "Web Code review page: pull requests of connected code servers and local branches, with summary, line comments, verdicts, and merge."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-code-review

English | [中文](README.zh.md)

## Summary

Members read, comment on, approve, and merge pull requests of connected code servers and branches of mounted workspaces on one page, and can hand a review or a fix to an agent. The page shows only what each source can do and says why an action is off.

The source filter distinguishes accounts on the same server. Pasted links use the selected account. The connection button opens Apps in Plugins, even when a server is already connected.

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

Choose this package beside `@moonweaveai/orsus-experimental-code-review` in a Web profile. It has no settings.

### Minimal configuration

```yaml
- name: '@moonweaveai/orsus-experimental-client-ui-code-review'
```

### The page

`#/review` lists open reviews in three groups: those that need you, yours, and your team's. `#/review/<provider>/<repository>/<number>` opens one. Pasting a review's address into the search field opens it. The sidebar row, under More, shows how many reviews need you.

The Source issues button names the number of affected sources. Open it to retry one source, retry all, or manage connections. Dismissing the notice leaves a toolbar button to reopen it until the affected sources recover or are removed.

The summary groups commits and reviews by time. Select a comment to expand its file and lines. Review creates a private draft. Edit it and preview the account, target and commit. Opt into GitHub comments on matching added lines in the preview. Editing the body clears this choice. Confirming publication posts a comment from the connected account. Approval and merge each require their own confirmation. If the server cannot confirm publication, check the pull request before unlocking the draft. Orsus never retries a submission automatically.

In the Changes view, `J` and `K` move between files, `N` and `P` between changes, and `C` comments on the next change. Shift-click extends a comment over a range of lines. Below 1024 px the list and the open review are separate steps; up to 1100 px the changes take the list's room and a button brings it back.

<a id="understand-the-implementation"></a>
## Understand the implementation

**State.** `CodeReviewController` holds the page state and calls the `codeReview` Remote. A newer read cancels the one it replaces, and a change of member cancels every call and forgets what was read. A reload keeps what is on screen until the new answer arrives.

**Head commit.** Verdicts, line comments, and merges send the head commit of the differences on screen. A moved branch is refused by the Host and the page offers to read again.

**Large differences.** Each file is a list of rows with estimated or measured heights, and only the rows near the visible part are in the document. Lines are drawn by the comparison rows of `@moonweaveai/orsus-client-ui-primitives`. Generated files, files with more than 500 changed lines, and files marked viewed start folded.

**Outside content.** Descriptions and comments support Markdown and common GitHub HTML formatting. Tab to a section such as Release notes and press Enter or Space to expand it. The page rebuilds headings, lists, quotes, code and HTTP(S) links from inert markup. It discards HTML images and scripts. Markdown images load only on request. Viewed marks are kept in browser storage and end when the file's difference changes.

<a id="model-experience"></a>
## Model Experience

None, as this browser page registers no model-facing input. Asking an agent starts a Session through the Host package, which owns what the model sees.

#### KV Cache effect

Independent; the package contributes nothing to a model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No pinning** — the list cannot keep a review on top.
- **No mentions** — the comment box sends plain Markdown; the Review menu starts an agent.
- **Ages** — relative times are counted from the last read, not from the current second.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
