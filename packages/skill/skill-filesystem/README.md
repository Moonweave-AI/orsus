---
description: "The local filesystem skill provider for users and maintainers authoring local skills or configuring how project, custom, and user skill roots are discovered and watched."
kind: "package-reference"
---

# @moonweaveai/orsus-skill-filesystem

English | [中文](README.zh.md)

## Summary

Agents can use local skills from the repository, a custom directory, or the user's agent configuration: author a skill as a directory bundle with a `SKILL.md` or a flat `<name>.md` file under any scanned root, and it appears in the session catalog. The provider discovers the project, custom, and user roots, parses each skill's YAML frontmatter, and watches the directories, so new, renamed, or deleted skills reach agents without a restart. Choose it when skills live on disk — the registry (`orsus-skill`) accepts any provider, and another provider can supply skills from elsewhere.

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

Mount the plugin to make local skills available to agents. It scans the project, custom, and user skill roots below, parses each skill's frontmatter into a catalog entry, and loads the body on demand; it also watches the roots so new, renamed, or deleted skills reach the next catalog without a restart.

### When to choose it

Use this provider when skills live on disk — in the repository, a custom directory, or the user's agent configuration. Avoid it when skills come from a remote registry or embedded plugin data: the registry accepts any provider, and this package is one implementation.

### Skill format

A skill is either a directory bundle `<name>/SKILL.md` or a flat file `<name>.md` at the top level of a scanned root; nested `**/SKILL.md` files are deliberately not discovered. The file starts with YAML frontmatter: required `name` and `description`, plus optional `whenToUse`, `metadata`, `disable-model-invocation`, and `user-invocable`.

`disable-model-invocation: true` keeps the skill out of model-facing catalogs and loaders; `user-invocable: false` keeps it out of human-facing commands, and omitted fields default to permitting their surface. The two keys accept YAML booleans plus the case-insensitive `true`/`false`, `yes`/`no`, `on`/`off`, and `1`/`0` forms; a rejected spelling or a non-boolean value drops the whole skill with a warning rather than silently permitting a surface.

Catalog entries and loaded skills expose the resolved instruction-file path, so symlinked directories and flat files can open as regular-file previews. Reload locators and resource bases retain the discovered paths, including symlinks.

The catalog and the body have separate lifecycles: discovery parses frontmatter into the catalog entry, and every load re-reads the current file, so editing a skill body needs no versioning or cache invalidation.

### Roots and priority

Default roots are scanned in this provider's rank order:

| Rank | Source | Path |
|---|---|---|
| 50 | `project-orsus` | `<projectRoot>/.orsus/skills` |
| 100 | `project-dsh` | `<projectRoot>/.dsh/skills` |
| 200 | `project-agents` | `<projectRoot>/.agents/skills` |
| 300 | `custom` | `Config.customSkillDirs` |
| 400 | `user-orsus` | `<orsusHome>/skills` |
| 500 | `user-agents` | `<agentsHome>/skills` |
| 700 | `third-party` | `Config.thirdPartySkillDirs`; invisible until a human approves the directory digest |

Project roots load only when a person trusted them, when listed in `Config.trustedProjectRoots`, or when `Config.trustProjectRoots: true`, failing closed for untrusted repositories. Trust is kept in `trusted-skill-folders.json` in the Harness home, which file tools and confined commands cannot write and no setting reaches; it names real paths, and trusting a folder trusts neither its parents nor folders inside it. An unreadable list trusts nothing. `TrustedFolders` reads and changes the list, `projectSkillFolder` reports the project skills a folder holds without reading them, and `skill-filesystem/reload` applies a change without a restart. The project root is the nearest ancestor containing `.git`; without one, the current cwd is used. The user Orsus root skips its `.system` child. `includeDefaultRoots: false` omits the project and user rows plus the `$ORSUS_BUNDLED_SKILL_DIR` default so an isolated provider sees only its own configured roots; `bundledSkillDir` adds a bundled root at rank 600. A corrupt or unreadable `.disabled.json` fails closed and withholds local skills rather than re-enabling disabled ones.

### Mount and configure

Load the plugin alongside the skill registry; it requires `ctx.skills`.

```yaml
- name: '@moonweaveai/orsus-skill'
- name: '@moonweaveai/orsus-skill-filesystem'
```

| Field | Default | Meaning |
|---|---|---|
| `providerName` | `filesystem` | Unique provider name registered on `ctx.skills` |
| `includeDefaultRoots` | `true` | Include project and user roots around `customSkillDirs` |
| `orsusHome` | `$ORSUS_HOME` or `~/.orsus` | Harness config root; its `skills` subdirectory is scanned |
| `agentsHome` | `$ORSUS_AGENTS_HOME` or `~/.agents` | Shared agent config root scanned for compatible skills |
| `customSkillDirs` | `[]` | Additional local skill roots, after project roots and before user roots |
| `thirdPartySkillDirs` | `[]` | Third-party skill roots; each skill needs `metadata.publisher` and `metadata.version`, parses strictly, and needs a human review |
| `reviewLedgerPath` | `<orsusHome>/skill-reviews.jsonl` | Append-only JSONL ledger of review decisions; each line carries an HMAC chained to the previous authentic line |
| `reviewKeyPath` | `<orsusHome>/skill-review.key` | 32-byte secret that authenticates ledger lines, created with owner-only access on the first decision |
| `thirdPartyMaxFiles` | `256` | Most files in a third-party skill directory; larger skills are ignored |
| `thirdPartyMaxBytes` | `8388608` | Most bytes in a third-party skill directory; larger skills are ignored |
| `watch` | `true` | Watch local roots and invalidate the provider when the catalog may have changed |
| `bundledSkillDir` | — | Bundled skill root scanned at rank 600 when configured |

The remaining `watch*` fields tune Chokidar behavior — polling, stability window, interval, project cap, and symlink following. The generated [configuration catalog](../../../docs/config-catalog.md#moonweaveaiorsus-skill-filesystem) is the exhaustive source for every field.

### Change detection

Existing roots are watched, so adding, renaming, or deleting a skill (or editing its frontmatter) triggers a catalog refresh for the next model step; edits below `references`, `scripts`, `assets`, and other bundle resources do not. The first-party `write` and `edit` tools invalidate the provider directly when their target could affect a watched skill, so the model observes its own filesystem mutation without waiting for the host watcher. External IDE, Git, and shell changes are picked up by the host watcher, and a root that does not exist yet is probed until it appears.

### Reviewing third-party skills

With `thirdPartySkillDirs` set and a command registry mounted, `/skill-review` lists the third-party skills awaiting review with their publisher, version, and digest. `/skill-review approve|revoke <name> <digest>` records a decision for exactly that digest. Each decision is recorded with the Session and the logged `command/run` event that carried it, and neither the command nor its result reaches the model. A stale digest, an unknown skill, or a malformed line is refused with a reason. The approval service is not used, because it asks only inside an open turn and a person reviews between turns. Without third-party roots the command is not registered.

### Observable success and failures

A valid skill under any scanned root appears in the session catalog sorted by name, and loading it returns the current file body. A file without valid frontmatter, an invalid name, or an invalid invocation value is skipped with a warning, so the model catalog receives no per-skill diagnostic and cannot distinguish an absent skill from an invalid one. Unexpected discovery or read failures leave the catalog observation incomplete rather than replacing the last-good view with a misleading deletion.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how discovery and watching are organized; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design concept

The provider is built on two separations. First, catalog versus body: discovery parses frontmatter into summaries, while every load re-reads the file, so body edits need no hash, revision, or cache invalidation. Second, discovery versus watching: `list()` scans roots and resolves the project root through `ctx.fs` when a filesystem service is present (falling back to abortable Node I/O), while a separate watch manager owns Chokidar handles, missing-root probes, and invalidation.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry, provider, root resolution, frontmatter parsing, watch manager |
| [`src/third-party.ts`](src/third-party.ts) | Directory snapshots and digests, digest cache, authenticated review ledger |
| [`src/review-command.ts`](src/review-command.ts) | `/skill-review` and the review authority it backs |

### Discovery flow

Discovery resolves the root list for the lookup cwd, asks the watch manager to attach to each root, then scans each root's direct entries: directory bundles resolve `<name>/SKILL.md`, flat files resolve `<name>.md`. Each file is parsed for frontmatter — `name` must be kebab-case, `description` is required, and the invocation keys resolve through the strict boolean grammar — and candidates carry the root's source label and rank so the registry can merge them with other providers. Confirmed missing paths are valid empty state; malformed or non-text entries warn and skip.

### Watching and invalidation

Existing roots are watched by Chokidar at depth 1; a root that does not exist is followed from its nearest existing ancestor one missing segment at a time using `fs.watchFile`. Relevant events — direct bundle add/remove, flat `.md` add/remove, and direct `SKILL.md` add/remove/change — coalesce into one provider invalidation per microtask batch, while resource-subtree changes are ignored. The watch manager is bounded by `watchMaxProjects`, logs and retries failed startup, and closes every handle at teardown. First-party `write`/`edit` mutations invalidate synchronously through the `fs/observed` event.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the registry contract to the consumer that renders discovered skills and the home-path resolution used by the config defaults.

- [Skill subsystem reference](../../../docs/subsystems/skills.md) — the registry contract and the local discovery priority table.
- [skill package](../skill/README.md) — the registry this provider registers on.
- [tool-skill package](../tool-skill/README.md) — how discovered skills reach the session catalog and the model.
- [home-paths package](../../util/home-paths/README.md) — how `orsusHome` and `agentsHome` resolve.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through `orsus-tool-skill`, which renders this provider's invocable names and capped descriptions into the initial or replacement catalog and a selected current instruction body plus resource-base guidance into retained tool history while paths, provider ranks, and disabled skills remain hidden.

#### KV Cache effect

Watcher invalidation can cause the named consumer to append a replacement catalog to the existing request history. Body-only edits leave the catalog digest unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the provider is a poor fit or needs special operational care. They are current package constraints, not a task backlog.

- **Discovery is one level deep** — only `<root>/<name>/SKILL.md` and `<root>/<name>.md` are recognized; nested skill trees and package manifests are ignored.
- **Review files belong in the Harness home**. At load, both `reviewKeyPath` and `reviewLedgerPath` must resolve inside that home after resolving existing symlinks. If either file was configured elsewhere, move it into the Harness home and update its override. Preserve the existing key and ledger together to retain reviews. Keep the Harness home outside Session-writable locations. The Session read guard covers the default location, and a Session in `danger-full-access` mode can read the key. The ledger warns and ignores lines with invalid authentication, including copied or edited lines. Anyone who can write the ledger can still undo a revocation by restoring an authentic earlier prefix.
- **Use-time checks read the whole directory** — `get()` and `readResource()` of a third-party skill read every file once (up to `thirdPartyMaxFiles` and `thirdPartyMaxBytes`), digest those bytes, and serve them from memory; discovery reuses a cached digest while each file's size, timestamps, and inode are unchanged.
- **Third-party directories cannot contain links** — a symbolic link or special file makes the skill unreviewable and it is ignored with a warning.
- **Project scope is the nearest `.git` ancestor** — workspaces without that marker fall back to the supplied cwd, with no alternate project-root marker or monorepo subproject selection.
- **Malformed entries disappear with a warning** — the model catalog receives no per-skill diagnostic and cannot distinguish an absent skill from an invalid one; unexpected I/O failures preserve the last-good catalog instead.
- **Missing-root observation polls one path segment** — roots absent at startup use `fs.watchFile` at `watchPollIntervalMs` until Chokidar can attach, trading bounded detection latency for reliable creation detection across IDE, Git, and shell workflows.
- **No body revision protocol** — a loaded body is ordinary retained tool history; later file edits affect later calls but neither rewrite old results nor announce that the body changed.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the code. A TODO in `src/index.ts` proposes extracting the Chokidar and missing-root observation into a Cordis file-watch service, keeping skill filtering and invalidation here; the missing-root polling tradeoff documented above is part of that open design.

</details>
