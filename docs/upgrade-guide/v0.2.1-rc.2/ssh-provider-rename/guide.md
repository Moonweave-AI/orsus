---
kind: upgrade-guide
description: "SSH filesystem, subprocess, and sandbox provider packages are renamed to remote-helper packages, and helper protocol and schema exports move to @moonweaveai/dsh-remote-helper."
---

# SSH provider packages renamed to `*-remote-helper`

English | [中文](guide.zh.md)

## Change

The three remote execution provider packages are renamed so they work over any `HelperTransport` rather than only OpenSSH, and the shared protocol, schemas, TLS-PSK stream authentication, artifact verification, and lease helpers move from `@moonweaveai/dsh-ssh` to `@moonweaveai/dsh-remote-helper`.

| Previous package or export | Replacement |
|---|---|
| `@moonweaveai/dsh-fs-ssh` (`SshFileSystem`) | `@moonweaveai/dsh-fs-remote-helper` (`RemoteHelperFileSystem`) |
| `@moonweaveai/dsh-subprocess-ssh` (`SshSubprocessRuntime`) | `@moonweaveai/dsh-subprocess-remote-helper` (`RemoteHelperSubprocessRuntime`) |
| `@moonweaveai/dsh-sandbox-ssh` (`SshSandboxProvider`) | `@moonweaveai/dsh-sandbox-remote-helper` (`RemoteHelperSandboxProvider`) |
| `@moonweaveai/dsh-ssh/protocol`, `@moonweaveai/dsh-ssh/schemas` | `@moonweaveai/dsh-remote-helper` |

Each renamed provider accepts an optional `config.connection` string (default `'ssh'`) naming the `ctx.remoteHelper` connection or Cordis service to use, rather than an SSH host alias. Runtime behavior over `@moonweaveai/dsh-ssh` is unchanged. Deployments using custom `cordis.yml` profiles, patch layers, or direct package imports naming the old packages are affected.

## Migration

1. Replace the old package names in custom `cordis.yml` profiles, overlays, and `package.json` manifests (`config.connection` defaults to `"ssh"` and may be omitted for `@moonweaveai/dsh-ssh`):

```yaml
- id: fs
  name: "@moonweaveai/dsh-fs-remote-helper"
- id: subprocess
  name: "@moonweaveai/dsh-subprocess-remote-helper"
- id: sandbox
  name: "@moonweaveai/dsh-sandbox-remote-helper"
```

2. Update TypeScript imports from `SshFileSystem`, `SshSubprocessRuntime`, and `SshSandboxProvider` to `RemoteHelperFileSystem`, `RemoteHelperSubprocessRuntime`, and `RemoteHelperSandboxProvider`, and replace `@moonweaveai/dsh-ssh/protocol` or `@moonweaveai/dsh-ssh/schemas` imports with `@moonweaveai/dsh-remote-helper`.
3. Reinstall dependencies and confirm your profile boots and passes checks against the configured remote connection without missing-package errors.
