---
kind: upgrade-guide
description: "SSH filesystem, subprocess, and sandbox provider packages are renamed to remote-helper packages, and helper protocol and schema exports move to @moonweaveai/cantilune-remote-helper."
---

# SSH provider packages renamed to `*-remote-helper`

English | [中文](guide.zh.md)

## Change

The three remote execution provider packages are renamed so they work over any `HelperTransport` rather than only OpenSSH, and the shared protocol, schemas, TLS-PSK stream authentication, artifact verification, and lease helpers move from `@moonweaveai/cantilune-ssh` to `@moonweaveai/cantilune-remote-helper`.

| Previous package or export | Replacement |
|---|---|
| `@moonweaveai/cantilune-fs-ssh` (`SshFileSystem`) | `@moonweaveai/cantilune-fs-remote-helper` (`RemoteHelperFileSystem`) |
| `@moonweaveai/cantilune-subprocess-ssh` (`SshSubprocessRuntime`) | `@moonweaveai/cantilune-subprocess-remote-helper` (`RemoteHelperSubprocessRuntime`) |
| `@moonweaveai/cantilune-sandbox-ssh` (`SshSandboxProvider`) | `@moonweaveai/cantilune-sandbox-remote-helper` (`RemoteHelperSandboxProvider`) |
| `@moonweaveai/cantilune-ssh/protocol`, `@moonweaveai/cantilune-ssh/schemas` | `@moonweaveai/cantilune-remote-helper` |
| `@moonweaveai/cantilune-ssh/src/protocol`, `/src/schemas`, `/src/stream-security`, `/src/verification` (the `./src/*` export of `dsh-ssh`) | `@moonweaveai/cantilune-remote-helper/src/protocol`, `/src/schemas`, `/src/stream-security`, `/src/verification` (its own `./src/*` export), or the same names from the `@moonweaveai/cantilune-remote-helper` root |

Each renamed provider accepts an optional `config.connection` string (default `'ssh'`) naming the `ctx.remoteHelper` connection or Cordis service to use, rather than an SSH host alias. Runtime behavior over `@moonweaveai/cantilune-ssh` is unchanged. Deployments using custom `cordis.yml` profiles, patch layers, or direct package imports naming the old packages are affected.

## Migration

1. Replace the old package names in custom `cordis.yml` profiles, overlays, and `package.json` manifests (`config.connection` defaults to `"ssh"` and may be omitted for `@moonweaveai/cantilune-ssh`):

```yaml
- id: fs
  name: "@moonweaveai/cantilune-fs-remote-helper"
- id: subprocess
  name: "@moonweaveai/cantilune-subprocess-remote-helper"
- id: sandbox
  name: "@moonweaveai/cantilune-sandbox-remote-helper"
```

2. Update TypeScript imports from `SshFileSystem`, `SshSubprocessRuntime`, and `SshSandboxProvider` to `RemoteHelperFileSystem`, `RemoteHelperSubprocessRuntime`, and `RemoteHelperSandboxProvider`, and replace `@moonweaveai/cantilune-ssh/protocol` or `@moonweaveai/cantilune-ssh/schemas` imports with `@moonweaveai/cantilune-remote-helper`. Deep imports of `@moonweaveai/cantilune-ssh/src/protocol`, `src/schemas`, `src/stream-security`, or `src/verification` no longer resolve, because those modules are no longer in `dsh-ssh`; import them from `@moonweaveai/cantilune-remote-helper/src/<module>` or the package root instead.
3. Reinstall dependencies and confirm your profile boots and passes checks against the configured remote connection without missing-package errors.
