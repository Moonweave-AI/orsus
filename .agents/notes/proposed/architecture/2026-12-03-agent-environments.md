# Agent Note: Agent environments

Status: proposed

English | [中文](2026-12-03-agent-environments.zh.md)

## Problem

Every resident, work Session and subagent runs its tools in the Host's own filesystem and process world. Agents share one set of files, one browser per Session, one computer-use target per deployment and the owner's credentials. A resident that browses an untrusted page acts from the same world that holds the owner's checkout and secrets. Agents cannot keep a persistent machine of their own, install tools without touching the owner's machine, or work in parallel without seeing each other's files, processes, cookies and screens.

The SSH family already runs filesystem, process, terminal, sandbox and PTC requests in another world through `ssh-helper-runtime`, but only over SSH and only for one configured host per deployment.

## Proposal

Add `ctx.environments`: a named, persistent, isolated execution world that any agent can be bound to. An environment supplies the existing `ctx.fs`, `ctx.subprocess`, `ctx.sandbox`, `ctx.terminals`, LSP and PTC seams through the remote-helper protocol, so tool names and schemas do not change when an agent moves from the Host to a container. Residents, work Sessions, subagents and teammates use the same seam; they differ only in configuration.

### Service

- `dsh-experimental-environment` owns the Service Definition: branded `EnvironmentId`, records with compare-and-swap revisions in the `environment` storage domain, owners (`resident`, `session`, `project`, `human`), reference-counted leases, idle suspend, destroy, snapshots and restore. `resolve(request): EnvironmentSpec` is the explicit defaulting step.
- A lease returns a remote-helper connection and the environment facts the model sees. The first lease starts or resumes the environment; the last release starts its idle timer.
- Validated config sets host-wide limits, `maxRunningEnvironments` and `maxTotalMemoryMiB`. A lease that would exceed them waits in a queue, where heartbeat ticks yield to work turns, or fails with `ENVIRONMENT_CAPACITY`.
- The package also contains the `host` provider, which represents the current Host world, and the `environment` tool family (`status`, `snapshot`, `restore`, `request_change`, `forward_port`).

### Remote-helper transports

- `dsh-remote-helper` (not experimental) takes the helper protocol, stream security, artifact verification and lease expiry out of `dsh-ssh` and defines `HelperTransport` with three implementations: `ssh`, `exec-stdio` (administrative RPC over `docker exec -i` or `container exec -i`, data streams over a bind-mounted Unix socket directory) and `vsock`.
- `fs-ssh`, `subprocess-ssh` and `sandbox-ssh` become `fs-remote-helper`, `subprocess-remote-helper` and `sandbox-remote-helper` with no behavior change. The rename gets an upgrade guide and updates every consumer in the same change.
- The helper ships at a fixed path inside every image, and the connection verifies its digest before readiness. Inside the environment the helper's sandbox is the Linux local backend, so sandbox modes still apply and the container is the outer wall.

### Providers and selection

| Provider | Hosts | Isolation |
|---|---|---|
| `environment-docker` | Any Docker Engine API socket: Docker Engine, rootless Podman, OrbStack, Colima, Podman machine, Docker Desktop | Container, optional gVisor or Kata |
| `environment-apple-container` | macOS 26 and later on Apple silicon | One VM per container |
| `host` | Any | Same-world sandbox |
| `environment-ssh` | Reachable POSIX hosts, including GPU servers | Whatever the host provides |
| `environment-remote-sandbox` | Hosted microVM APIs | microVM (only when a user needs it) |

The deployment lists isolated providers in preference order, and the first one whose runtime answers a probe wins: `apple-container`, then `docker`. Residents use that order; owner-interactive work Sessions default to `host`. When no listed isolated provider answers, `resolve()` fails with `ENVIRONMENT_PROVIDER_UNAVAILABLE` and never falls back to the Host.

### Binding

- The resident charter gains an `environment` section, `{ mode: 'own' | 'project' | 'host' | 'ephemeral', request }`. Widening it (host mode, more egress, GPUs, host mounts) is a charter change that needs a human approval.
- The resident preset gains an `environment-binding` row. At Agent creation it leases the environment and mounts the remote-helper providers in the Agent's isolate realm. Work Sessions get the same row with `mode: 'host'` and a `/environment` command. Subagents inherit the parent's binding; teammates and probation candidates are ephemeral.
- MCP stdio servers declared by a pack start inside the bound environment.
- Session events `environment/bound`, `environment/changed` and `environment/takeover` record every environment fact the model sees, so model-visible input stays logged.

### Images

- `cantilune/env-core` holds the helper, shell tools, git, ripgrep, Node 22, `uv` with CPython 3.12 and `pixi`. `cantilune/env-gui` adds Chromium, a virtual display, VNC, fonts, LibreOffice, Pandoc and diagram tools. `cantilune/env-gpu` adds CUDA layers.
- The display, VNC and Chromium start on the first browser, computer-use, `render(html)` or `look` call and stop after their own idle period.
- Large language stacks come from `pixi` or `uv` lockfiles over a shared `/cache` volume instead of being built into images. Images are pinned by digest; unpinned tags fail at load.

### Network and credentials

- Credentials never enter an environment. A host credential gateway, reached as `http://gateway.cantilune.internal/<service>/…` or a mounted Unix socket, forwards requests over TLS and adds the credential from `ctx.credentials`. SDK base URLs, MCP HTTP transports and the `git` credential helper point at it.
- All other traffic leaves through an SNI/DNS forward proxy that enforces the domain policy without decrypting TLS. Direct egress is blocked.
- The default posture allows package registries, scholarly and search APIs, GitHub and Hugging Face reads and general GET and HEAD reading; writes to unknown domains, webhooks and credentialed writes need approval. A turn that has seen untrusted content uses the strict allow list.
- A client that cannot change its base URL and needs a credential runs Host-side as an MCP server.

### Browser, desktop and takeover

- `browser-use-env` runs Chromium inside the environment with a persistent per-agent profile; the existing Playwright, Chrome DevTools and Stagehand providers attach over CDP. Profiles never store payment methods.
- `computer-use-env` drives the environment display and reuses the `cua` object API.
- A human can watch an environment and take over its browser or desktop from one right-sidebar workbench tab. Sign-in and checkout happen there; the agent never types the owner's passwords. The next turn sees a logged summary of what changed.

## Alternatives considered

**A new container runtime abstraction beside the SSH family.** Rejected: the SSH helper already implements every seam an environment needs, with cancellation and honest reporting of unconfirmed outcomes. A second implementation would duplicate that behavior and its tests.

**Per-kind runtimes (residents in containers, Sessions on the Host with different tools).** Rejected by the one-runtime rule: environment choice changes provider rows, never tool schemas.

**A TLS-intercepting proxy that adds credentials to any request.** Rejected: it needs a private root CA in every environment, breaks certificate-pinned clients and puts a decryption point on the path of all agent traffic.

**Fall back to the Host when no container runtime is available.** Rejected: a silent fallback removes the isolation that the binding promised. Misconfiguration fails loud.

**Build every domain stack into one large image.** Rejected: images of tens of gigabytes make cold starts slow and updates expensive; lockfiles over a shared cache give the same tools with smaller images.

## Acceptance criteria

- The tool catalog is identical across `host`, `docker` and `apple-container` bindings, with e2e runs in each.
- Four residents each run bash, a terminal, a browser and a virtual desktop at the same time without reading each other's files, processes, cookies or screens.
- A secret is never readable inside an environment; HTTPS to a denied domain is refused without TLS interception; an approved widening takes effect at the next request.
- Four `env-gui` and six `env-core` environments run within the configured memory limit.
- A human takes over a resident's browser, signs in, returns control, and the next turn sees the logged summary.
- SSH e2e and snapshot sessions are unchanged after the remote-helper rename.

## Risks

- The owner's Mac has no container runtime yet; S1 acceptance needs Apple `container` installed. Other users may lack a supported runtime and must use `host`, SSH or a hosted sandbox.
- Container misconfiguration could expose the Host. Mitigations: rootless containers, no privileged mode, no home-directory mounts, credentials only at the gateway, adversarial tests.
- The rename of the SSH provider packages is an externally visible change for configurations that name them.
- Browsing inside an agent's own environment still exposes the agent to prompt injection; taint labels and sink approvals remain the final barrier.
