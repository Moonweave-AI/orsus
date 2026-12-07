---
kind: upgrade-guide
description: "Resident Sessions can no longer read Harness secret and state files, and their shell is refused where that cannot be enforced."
---

# Resident Sessions cannot read Harness secrets or state

English | [中文](guide.zh.md)

## Change

Resident Sessions and their descendants can no longer read the Harness home or credential and `.env` files through file tools or shell commands. File tools also refuse process state such as `/proc` and `/dev/fd`, and the temporary and lock files beside the credential store are denied. With bubblewrap, a credential store whose directory cannot be hidden without hiding the workspace makes resident shell commands fail. `dsh-runtimes`, `skills`, `AGENTS.md`, and a workspace strictly inside the home stay readable. Resident shell commands now fail with `SANDBOX_UNAVAILABLE` on Windows, on Linux without bubblewrap, over SSH, with a custom `runnerCommand` or an unconfined executor, and in `danger-full-access`, including approved escalations. On macOS and Linux, tools in a resident shell that inspect other processes or start them through system services can fail. The organization profiles set the new `requireReadIsolation: true` resident key, which refuses resident tool calls when no sandbox policy enforces isolation. See [limits](../../../../packages/experimental/resident/README.md#use-this-package).

## Migration

1. Move files a resident needs out of the Harness home and into its workspace.
2. Run resident shell work on macOS, or on Linux with a working bubblewrap, in `read-only` or `workspace-write` mode.
3. In a custom composition that sets `requireReadIsolation: true`, keep `@moonweaveai/cantilune-sandbox-policy` mounted.
4. Confirm that a resident `read` of `$DSH_HOME/.credentials.yaml` is refused and a read in its workspace succeeds.
