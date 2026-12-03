# Agent Note: Atomic capabilities and self-extension

Status: proposed

English | [中文](2026-12-03-atomic-capabilities-and-self-extension.zh.md)

## Problem

Agents cannot draw, render a diagram, look at their own visual output, generate images or read a scientific PDF with its equations and tables. Domain work depends on what the model already knows instead of on installed and verified tools. When an agent lacks a capability, it has no way to find one and ask for it; a human must edit configuration. The MCP client targets an older protocol revision, so long-running MCP calls block the turn and MCP servers cannot show their own visual output. Each new capability so far has tended to arrive with its own page, which the owner has ruled out for Stage 2.

## Proposal

Add capabilities as small units, chosen in this order: an Agent Skill when existing tools can execute the procedure; a pinned MCP server inside the agent's environment when a maintained server exists and needs no Session policy; a Cordis atom when the capability needs Session events, policy hooks, approvals, budget accounting or Host services; a bundle that composes the others for one domain. An atom owns one complete capability seam (Service Definition, Provider, Consumer) with validated `Config` and no UI. Its Service Definition and tool family share one package unless a second consumer exists. A capability is never a new page.

### Atoms

- **`media`.** `ctx.media` with typed `generateImage`, `editImage`, `upscale` and `synthesizeSpeech` requests and tools `image_generate`, `image_edit`, `speech_synthesize`. `media-cloud` holds the OpenAI, Google and BFL or fal adapters as subpath modules; `media-comfyui` runs ComfyUI in a GPU environment. Outputs are attachments returned as tool-result image blocks, so the Session log records what the model saw. Costs go to the token meter and budget.
- **`render`.** One `render` tool with a `kind` discriminant (Mermaid, Graphviz, D2, Vega-Lite, WaveDrom, SVG, HTML, LaTeX, PDF page, Excalidraw, matplotlib, plotly) run in the environment, returning PNG or SVG plus a structured error with line and column. The same package provides `look`, which returns a file, URL, render result, PDF page or window as an image block, and a skill that teaches render, look, fix, render.
- **Document parsing.** MinerU, Docling and GROBID run as MCP servers inside images: Markdown with math, cropped figures, parsed tables, references and citation contexts. Parsed documents are indexed by content hash in the evidence ledger.

### Protocols

- **MCP 2026-07-28.** The client moves to the stateless core with Client ID Metadata Documents for remote servers. A long-running call under the Tasks extension becomes a `ctx.jobs` job that the agent collects later with `job_*` tools.
- **MCP Apps.** `mcp-apps-host` renders an MCP App UI resource as a sandboxed conversation node (no same origin, strict CSP, no top navigation). Domain visualizations (a backtest chart, a molecule, a CAD view, a waveform) come from the domain's MCP server, so Cantilune ships no domain pages. Calls from an app pass the normal tool pipeline with the Session's approvals.
- **Agent Skills.** The skill loader conforms to the Agent Skills specification. Skill scripts run inside the bound environment. Third-party skills carry publisher, version and digest and need review before enablement.
- **CloudEvents.** Webhooks, channel messages, connector pushes and feeds normalize into CloudEvents 1.0 envelopes with source, type, subject, trust label, dedup key and a cross-source cluster key before duty admission.
- **A2A v1.0** is deferred until the domain packs land. When scheduled, it is a new `a2a` package; the Stage 1 package stays removed.

### Self-extension

- `capability-catalog` indexes plugin market entries, the MCP registry with a curated allow list, skills, environment images and packs. `capability_find(query, kind?)` returns ranked entries with publisher, version, permissions, network needs, cost notes and evaluator results.
- `capability_request(entry, scope, reason)` raises a `capability-install` approval with an exact diff: what is installed, for which agent or environment, which domains and credentials it needs. On approval, `plugin-manager` installs into the requesting agent's preset or environment, never the whole deployment unless the owner chooses, and the Session receives the new tools at the next step with a logged `capability/installed` event.

### Authority over new capabilities

- Every tool result, recalled fact, admitted message and file read carries a trust label. The turn keeps the lowest trust that has influenced the model since the last human-verified input, and tool arguments derived while tainted carry that label. `taint` classifies sinks (external send, external write, egress widening, credential use, capability install, environment widening, memory write above `internal`, Space writes visible to others) and decides allow, approve or refuse. Agent-bus envelopes carry the sender's taint.
- New action classes: `environment-widen`, `environment-destroy`, `egress-widen`, `capability-install`, `media-generate` (routine within budget), `commerce-stage` (routine), `external-send`, `calendar-accept`, `publish`, `deploy`, `hardware-flash`. `trade`, `payment`, `transfer` and `purchase-confirm` are never-class.
- Approvals follow the two v7 paths. A foreground turn shows the approval inline through `ui-approval`, `SessionApprovalBar` or `ChannelApprovalBar`, and the turn resumes on decision. An unattended activation creates an inbox item with a continuation; approving it runs the approved action or resumes the suspended activation exactly once. A foreground approval never creates an inbox item.
- OpenTelemetry GenAI spans cover model calls, tool calls and agent steps. An append-only audit stream records approvals, egress decisions, installs, environment lifecycle and takeovers.

## Alternatives considered

**A page per capability (an image studio, a diagram editor, a capability store).** Rejected by the owner's Stage 2 rule: pages multiply navigation while the model already reaches capabilities through tools, and MCP Apps cover visual output.

**One package per vendor adapter and per tool family.** Rejected: thin HTTP adapters and a tool family with one consumer change together; splitting them adds packages without independent evolution.

**Let agents install capabilities without approval.** Rejected: installation adds code and network access, which is a security decision for a human; agent freedom stays bounded by approvals.

**Route every approval through the inbox.** Rejected by v7 experience: an inbox draft for a live turn does not resume the blocked turn and leaves dead items.

**A full CaMeL-style interpreter that separates control and data flow.** Rejected for Stage 2: it requires a constrained planning language that existing tools and models do not use. Label propagation with sink approvals gives most of the protection without changing the agent loop, and approvals remain the final barrier.

## Acceptance criteria

- Snapshot sessions show image generation, image editing, each render kind with a syntax-error report, and a render, look, fix, render loop.
- A long MCP tool call is collected by `job_output` after its turn ends; an MCP App renders in the sandbox and fails the escape tests.
- A recorded Session finds a missing capability, requests it, receives approval and uses the new tool in the same Session.
- Laundering through memory, the agent bus and files is blocked by taint in adversarial cases; approving an inbox item from a heartbeat tick runs the action exactly once.
- The client route table gains no page or navigation entry.

## Risks

- Third-party MCP servers and skills are a supply-chain risk; mitigations are digest pinning, a curated allow list, review before enablement and execution only inside environments.
- Label propagation does not prove the absence of implicit flows; a model can still be persuaded to choose a harmful but allowed action.
- Image providers change models and prices often; adapters stay thin and prices come from configuration.
- The MCP revision upgrade can break servers that depend on deprecated Roots, Sampling or Logging behavior.
