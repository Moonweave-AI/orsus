---
kind: upgrade-guide
description: "Agents can no longer read or write Harness secret and state files through file tools, or through shells that macOS Seatbelt or bubblewrap confine."
---

# Every agent is protected from Harness secrets and state

English | [中文](guide.zh.md)

## Change

Sessions without a resident restriction now get [Host-secret protection](../../../../packages/sandbox/sandbox-policy/README.md#understand-the-implementation). Resident restrictions are unchanged. Protected paths are the Harness homes, the credential store with its temporary and lock files, and the Harness-home `.env`. The `.env` in the Host's working directory stays readable to these Sessions, including any model key stored in it; resident restrictions still cover it. `dsh-runtimes`, `skills`, `AGENTS.md`, `attachments`, `cache/attachments`, and a workspace strictly inside a home stay readable.

- In every mode and on every OS, file tools cannot read, search, or write protected paths, including settings, patches, profiles, Session logs, and storage. On macOS and Linux they also refuse process state such as `/proc` and `/dev/fd`.
- A symlink placed directly in a Harness home protects its target too, so a symlinked `skills` directory becomes unreadable.
- In macOS shells and terminals confined to `read-only` or `workspace-write`, protected paths cannot be accessed; protected paths and their ancestor directories cannot be renamed or deleted; `open`, Apple events (`osascript` automation), and launchd job creation fail; tools that inspect other processes, such as `ps` and `lsof`, or read unlisted sysctl names fail.
- In bubblewrap shells, protected paths are hidden, and so is `/run/user/<uid>`, which breaks agents and services reached through its sockets.

Shells run without protection in `danger-full-access`, with Landlock, the Windows ACL runner, a custom `runnerCommand`, SSH, an unconfined executor, or when bubblewrap cannot hide a custom credential directory. The model is told; `bash` and `pwsh` cards show a notice.

## Migration

1. Move files an agent must read or edit out of the Harness home, or replace symlinks placed directly in it with real directories.
2. Keep model keys out of a project `.env` that agents must not read; use the credential store or the Harness-home `.env`.
3. For work that needs a blocked macOS or bubblewrap capability, approve a `danger-full-access` run, which has no protection.
4. Confirm that a `read` of `$DSH_HOME/.credentials.yaml` is refused and a workspace read succeeds.
