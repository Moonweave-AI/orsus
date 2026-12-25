# 11 References

Read the ones each chapter points to. Use them for facts about platforms and APIs, and for the experience references the owner chose. Do not copy another product's name, branding, art or exact copy.

Accessibility was checked on 2026-12-15. Some news sites block automated fetches; open them in a browser. Paper titles were checked against arXiv.

## Contents

- [Repository documents](#repository-documents)
- [The experience reference: ChatGPT Skydive](#the-experience-reference-chatgpt-skydive)
- [Other computer-use products](#other-computer-use-products)
- [Open-source computer-use systems](#open-source-computer-use-systems)
- [Research: computer-use agents](#research-computer-use-agents)
- [Research: human control and safety](#research-human-control-and-safety)
- [Research: memory](#research-memory)
- [Model APIs](#model-apis)
- [Electron](#electron)
- [macOS](#macos)
- [Windows](#windows)
- [Linux](#linux)
- [Browsers and CDP](#browsers-and-cdp)
- [Containers and images](#containers-and-images)
- [Speech](#speech)
- [Memory infrastructure](#memory-infrastructure)
- [Interaction design, performance and accessibility](#interaction-design-performance-and-accessibility)
- [Security](#security)
- [Antigravity](#antigravity)

## Repository documents

**Product checkout (`/Users/chikakomari/MoonweaveAI/cantilune/.worktrees/s2-integration`)**

- Rules and architecture:
  - `AGENTS.md`;
  - `docs/architecture.md`;
  - `docs/glossary.md`;
  - `docs/cordis-primer.md`;
  - `docs/defensive-patterns/README.md`;
  - `docs/development.md`;
  - `docs/testing.md`.
- Cookbooks and formats:
  - `docs/cookbook/adding-a-tool.md`;
  - `docs/cookbook/reviewing-persistence-type-changes.md`;
  - `docs/session-format-status.md`.
- Subsystems:
  - `docs/subsystems/computer-use.md`;
  - `docs/subsystems/browser-use.md`;
  - `docs/subsystems/environments.md`;
  - `docs/subsystems/approval.md`;
  - `docs/subsystems/autonomy.md`;
  - `docs/subsystems/permission-presets.md`;
  - `docs/subsystems/intervention.md`;
  - `docs/subsystems/memory.md`;
  - `docs/subsystems/resident.md`;
  - `docs/subsystems/settings.md`;
  - `docs/subsystems/credentials.md`;
  - `docs/subsystems/sandbox.md`.
- Memory system:
  - `memory-system/docs/ORSUS_MEMORY_ULTIMATE_REFERENCE_EN.md`;
  - `memory-system/docs/RUNBOOK_AND_ARCHITECTURE.md`;
  - `memory-system/eval/README.md`;
  - `memory-system/infra/README.md`.
- Desktop app:
  - `apps/desktop/README.md`;
  - `apps/desktop/packaging/README.md`;
  - `apps/desktop/windows-signing/README.md`.
- Benchmarks and snapshots: `benchmarks/AGENTS.md`, `snapshots/AGENTS.md`.
- Skills:
  - `.agents/skills/orsus-client-ui-ux/SKILL.md`;
  - `.agents/skills/orsus-responsive-ui/SKILL.md`;
  - `.agents/skills/orsus-error-handling/SKILL.md`;
  - `.agents/skills/orsus-speed-up-perf/SKILL.md`;
  - `.agents/skills/orsus-ci-test-reliability/SKILL.md`;
  - `.agents/skills/orsus-pre-push-checks/SKILL.md`;
  - `.agents/skills/orsus-create-upgrade-guide/SKILL.md`;
  - `.agents/skills/orsus-prose-standard/SKILL.md`;
  - `.agents/skills/orsus-doc/SKILL.md`;
  - `.agents/skills/record-browser-gif/SKILL.md`;
  - `.agents/skills/orsus-code-review/SKILL.md`.

**Design Lab (`/Users/chikakomari/MoonweaveAI/cantilune-org-worktrees/design-lab-v7`)**

- Flows: `FLOWS.md`, section "Computer use (v7.13)".
- Specs:
  - `specs/AUTHORITY.md`;
  - `specs/AGENT-FREEDOM.md`;
  - `specs/SHARED.md`;
  - `specs/THEME.md`;
  - `specs/LANDING-MAP.md`;
  - `specs/landing/COMMON.md`;
  - `specs/landing/VISUAL-PARITY.md`;
  - `specs/rebuild/HANDOFF.md`;
  - `specs/rebuild/contract-knowledge.md` (an earlier memory and knowledge contract; check it against the engine before reuse).
- Code: `lab/src/pages/computer/`, `lab/src/pages/settings/ComputerUse.tsx`.

**Earlier plans (main checkout, read only)**

- `.agents/skills/orsus-stage2-delivery/references/plan.md`, sections 7 (agent computer), 8 (browser and desktop in containers) and 21 (decisions D1–D13).

## The experience reference: ChatGPT Skydive

OpenAI announced Skydive on 2026-12-14. It is ChatGPT operating the person's Mac by voice, with a small floating bar, live screen understanding, takeover by moving the mouse, and review before sending. The owner chose it as the model for full screen.

- [OpenAI: Meet Skydive](https://openai.com/index/meet-skydive/)
- [OpenAI community announcement](https://community.openai.com/t/meet-skydive-use-your-computer-at-the-speed-of-thought/1431315)
- [TechCrunch (2026-12-14)](https://techcrunch.com/2026/12/14/openais-skydive-offers-high-speed-voice-controlled-computer-use/)
- [MacRumors](https://www.macrumors.com/2026/12/14/openai-skydive-real-time-mac-control/)
- [The Decoder](https://the-decoder.com/openai-launches-skydive-to-let-chatgpt-control-computers-via-live-video/)
- [VentureBeat](https://venturebeat.com/orchestration/openai-unveils-skydive-a-persistent-audio-visual-agent-that-controls-your-entire-computer-by-voice-in-near-realtime)
- [Fast Company](https://www.fastcompany.com/91658001/openai-skydive-ai-model-release)
- [Neowin](https://www.neowin.net/news/openai-introduces-skydive-bringing-10x-faster-computer-use-to-chatgpt/)
- [Android Authority](https://www.androidauthority.com/openai-skydive-computer-use-3746433/)
- [TechSpot](https://www.techspot.com/news/114962-openai-skydive-chatgpt-operate-computer-but-time-20x.html)
- [Tech Times](https://www.techtimes.com/articles/332579/20261215/openai-introduces-skydive-control-your-mac-hands-free-chatgpt-voice.htm)
- [Interesting Engineering](https://interestingengineering.com/ai-robotics/openai-skydive-chatgpt-desktop-control)
- [Yahoo Tech](https://tech.yahoo.com/ai/chatgpt/articles/openai-launches-skydive-let-chatgpt-213500977.html)
- [Korben](https://korben.info/en/skydive-chatgpt-controls-mac-voice-not-in-europe.html)
- Practical guides:
  - [aiagentskit](https://aiagentskit.com/blog/openai-skydive-computer-use-guide/)
  - [contextbolt](https://contextbolt.com/blog/chatgpt-skydive/)
  - [Fello AI](https://felloai.com/chatgpt-skydive/)
- Background on the Sky team's Mac interface:
  - [TechCrunch (2025-10-23)](https://techcrunch.com/2025/10/23/openai-buys-sky-an-ai-interface-for-mac/)
  - [AppleInsider](https://appleinsider.com/articles/25/10/23/openai-adds-sky-team-to-give-chatgpt-real-control-on-your-mac)
- [ChatGPT computer use documentation](https://learn.chatgpt.com/docs/computer-use.md)

## Other computer-use products

- [ChatGPT agent](https://help.openai.com/en/articles/11752874-chatgpt-agent)
- [Using cloud browser in ChatGPT](https://help-lb.openai.com/en/articles/20001280-using-cloud-browser-in-chatgpt)
- [Claude Code computer use](https://code.claude.com/docs/en/computer-use)
- [Claude Cowork: let Claude use your computer](https://support.claude.com/en/articles/14128542-let-claude-use-your-computer-in-cowork.md)
- [Claude in Chrome permissions guide](https://support.claude.com/en/articles/12902446-claude-in-chrome-permissions-guide)
- [Browserbase session live view](https://docs.browserbase.com/features/session-live-view)
- [Manus desktop](https://manus.im/docs/features/desktop.md)
- [Microsoft: experimental agentic features in Windows](https://support.microsoft.com/en-us/windows/ai/ai-features/experimental-agentic-features)
- [MacStories on the Codex app's computer use](https://www.macstories.net/notes/openais-new-codex-app-has-the-best-computer-use-feature-ive-ever-tested/)
- [Microsoft Research: Magentic-UI](https://www.microsoft.com/en-us/research/blog/magentic-ui-an-experimental-human-centered-web-agent/)
- [Google: architecting security for agentic capabilities in Chrome](https://blog.google/security/architecting-security-for-agentic/)

## Open-source computer-use systems

- [trycua/cua](https://github.com/trycua/cua) and [its Cua Driver](https://github.com/trycua/cua/tree/main/libs/cua-driver), from which the macOS helper derives.
- [bytebot](https://github.com/bytebot-ai/bytebot): a containerized desktop agent.
- [UI-TARS-desktop](https://github.com/bytedance/UI-TARS-desktop)
- [E2B Surf](https://github.com/e2b-dev/surf): a cloud desktop with live view.
- [OpenAdapt](https://github.com/OpenAdaptAI/OpenAdapt): learning from demonstrations.
- [Microsoft UFO](https://github.com/microsoft/UFO) ([docs](https://microsoft.github.io/UFO/))
- [Anthropic computer-use demo](https://github.com/anthropics/anthropic-quickstarts/tree/main/computer-use-demo)
- [OpenCUA](https://github.com/xlang-ai/OpenCUA)

## Research: computer-use agents

- [OSWorld: Benchmarking Multimodal Agents for Open-Ended Tasks in Real Computer Environments (2404.07972)](https://arxiv.org/abs/2404.07972)
- [WebArena: A Realistic Web Environment for Building Autonomous Agents (2307.13854)](https://arxiv.org/abs/2307.13854)
- [VisualWebArena (2401.13649)](https://arxiv.org/abs/2401.13649)
- [Windows Agent Arena (2409.08264)](https://arxiv.org/abs/2409.08264)
- [Mind2Web: Towards a Generalist Agent for the Web (2306.06070)](https://arxiv.org/abs/2306.06070)
- [AndroidWorld (2405.14573)](https://arxiv.org/abs/2405.14573)
- [UI-TARS: Pioneering Automated GUI Interaction with Native Agents (2501.12326)](https://arxiv.org/abs/2501.12326)
- [Agent S: An Open Agentic Framework that Uses Computers Like a Human (2410.08164)](https://arxiv.org/abs/2410.08164)
- [Agent S2 (2504.00906)](https://arxiv.org/abs/2504.00906)
- [OpenCUA: Open Foundations for Computer-Use Agents (2508.09123)](https://arxiv.org/abs/2508.09123)
- [Scaling Agents for Computer Use (2510.02250)](https://arxiv.org/abs/2510.02250)
- [UFO2: The Desktop AgentOS (2504.14603)](https://arxiv.org/abs/2504.14603)
- [OmniParser for Pure Vision Based GUI Agent (2408.00203)](https://arxiv.org/abs/2408.00203)
- [SeeClick: Harnessing GUI Grounding for Advanced Visual GUI Agents (2401.10935)](https://arxiv.org/abs/2401.10935)
- [UGround: Navigating the Digital World as Humans Do (2410.05243)](https://arxiv.org/abs/2410.05243)
- [Scaling Computer-Use Grounding via User Interface Decomposition and Synthesis (2505.13227)](https://arxiv.org/abs/2505.13227)
- [CogAgent: A Visual Language Model for GUI Agents (2312.08914)](https://arxiv.org/abs/2312.08914)
- [Qwen2.5-VL Technical Report (2502.13923)](https://arxiv.org/abs/2502.13923)
- [Agent Workflow Memory (2409.07429)](https://arxiv.org/abs/2409.07429): learning reusable workflows. Background for MM-5.
- [Voyager: An Open-Ended Embodied Agent with Large Language Models (2305.16291)](https://arxiv.org/abs/2305.16291): a skill library.
- [Reflexion: Language Agents with Verbal Reinforcement Learning (2303.11366)](https://arxiv.org/abs/2303.11366)

## Research: human control and safety

- [Magentic-UI: Towards Human-in-the-loop Agentic Systems (2507.22358)](https://arxiv.org/abs/2507.22358)
- [CowPilot: A Framework for Autonomous and Human-Agent Collaborative Web Navigation (2501.16609)](https://arxiv.org/abs/2501.16609)
- [Cocoa: Co-Planning and Co-Execution with AI Agents (2412.10999)](https://arxiv.org/abs/2412.10999)
- [Interactive Debugging and Steering of Multi-Agent AI Systems (2503.02068)](https://arxiv.org/abs/2503.02068)
- [Levels of Autonomy for AI Agents (2506.12469)](https://arxiv.org/abs/2506.12469)
- [Defeating Prompt Injections by Design (CaMeL, 2503.18813)](https://arxiv.org/abs/2503.18813)
- [Progent: Programmable Privilege Control for LLM Agents (2504.11703)](https://arxiv.org/abs/2504.11703)
- [EIA: Environmental Injection Attack on Generalist Web Agents (2409.11295)](https://arxiv.org/abs/2409.11295)
- [Attacking Vision-Language Computer Agents via Pop-ups (2411.02391)](https://arxiv.org/abs/2411.02391)
- [VPI-Bench: Visual Prompt Injection Attacks for Computer-Use Agents (2506.02456)](https://arxiv.org/abs/2506.02456)
- [RedTeamCUA: Realistic Adversarial Testing of Computer-Use Agents (2505.21936)](https://arxiv.org/abs/2505.21936)
- [OS-Harm: A Benchmark for Measuring Safety of Computer Use Agents (2506.14866)](https://arxiv.org/abs/2506.14866)
- [Guidelines for Human-AI Interaction (CHI 2019)](https://dl.acm.org/doi/10.1145/3290605.3300233)

## Research: memory

- [Zep: A Temporal Knowledge Graph Architecture for Agent Memory (2501.13956)](https://arxiv.org/abs/2501.13956): bitemporal facts.
- [Mem0: Building Production-Ready AI Agents with Scalable Long-Term Memory (2504.19413)](https://arxiv.org/abs/2504.19413)
- [MemGPT: Towards LLMs as Operating Systems (2310.08560)](https://arxiv.org/abs/2310.08560)
- [A-MEM: Agentic Memory for LLM Agents (2502.12110)](https://arxiv.org/abs/2502.12110)
- [HippoRAG: Neurobiologically Inspired Long-Term Memory for Large Language Models (2405.14831)](https://arxiv.org/abs/2405.14831): personalized PageRank over a graph.
- [LongMemEval (2410.10813)](https://arxiv.org/abs/2410.10813)
- [Evaluating Very Long-Term Conversational Memory of LLM Agents (LoCoMo, 2402.17753)](https://arxiv.org/abs/2402.17753)
- [Generative Agents: Interactive Simulacra of Human Behavior (2304.03442)](https://arxiv.org/abs/2304.03442): reflection.

## Model APIs

- [Anthropic computer use tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool)
- [OpenAI computer use](https://platform.openai.com/docs/guides/tools-computer-use)
- [Gemini computer use](https://ai.google.dev/gemini-api/docs/computer-use)
- [OpenAI realtime transcription](https://platform.openai.com/docs/guides/realtime-transcription)
- [Gemini Live API](https://ai.google.dev/gemini-api/docs/live)
- [Anthropic prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)

## Electron

- [globalShortcut](https://www.electronjs.org/docs/latest/api/global-shortcut)
- [BrowserWindow](https://www.electronjs.org/docs/latest/api/browser-window): `setIgnoreMouseEvents`, `setContentProtection`, `setAlwaysOnTop` levels, `setVisibleOnAllWorkspaces`, `showInactive`.
- [Window customization](https://www.electronjs.org/docs/latest/tutorial/window-customization): transparent and click-through windows.
- [systemPreferences](https://www.electronjs.org/docs/latest/api/system-preferences): `getMediaAccessStatus`, `isTrustedAccessibilityClient`, `askForMediaAccess`.
- [desktopCapturer](https://www.electronjs.org/docs/latest/api/desktop-capturer)
- [screen](https://www.electronjs.org/docs/latest/api/screen)
- [Tray](https://www.electronjs.org/docs/latest/api/tray)
- [WebContentsView](https://www.electronjs.org/docs/latest/api/web-contents-view)
- [Debugger (CDP)](https://www.electronjs.org/docs/latest/api/debugger)
- [session](https://www.electronjs.org/docs/latest/api/session): partitions, `setPermissionRequestHandler`.
- [MessagePorts](https://www.electronjs.org/docs/latest/tutorial/message-ports)
- [Security checklist](https://www.electronjs.org/docs/latest/tutorial/security)
- [Performance](https://www.electronjs.org/docs/latest/tutorial/performance)
- [Code signing](https://www.electronjs.org/docs/latest/tutorial/code-signing)
- [electron-builder macOS options](https://www.electron.build/docs/mac)

## macOS

- [ScreenCaptureKit](https://developer.apple.com/documentation/screencapturekit)
- [SCScreenshotManager](https://developer.apple.com/documentation/screencapturekit/scscreenshotmanager)
- [SCContentFilter](https://developer.apple.com/documentation/screencapturekit/sccontentfilter)
- [Quartz Event Services](https://developer.apple.com/documentation/coregraphics/quartz-event-services): `CGEventTapCreate`, `CGEventPost`, `CGEventPostToPid`, event source user data.
- [AXUIElement](https://developer.apple.com/documentation/applicationservices/axuielement_h)
- [AXIsProcessTrustedWithOptions](https://developer.apple.com/documentation/applicationservices/1459186-axisprocesstrustedwithoptions)
- [Hardened runtime](https://developer.apple.com/documentation/security/hardened-runtime)
- [Notarizing macOS software](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)

## Windows

- [SendInput](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput)
- [LowLevelMouseProc](https://learn.microsoft.com/en-us/windows/win32/winmsg/lowlevelmouseproc)
- [MSLLHOOKSTRUCT](https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-msllhookstruct): `LLMHF_INJECTED`, `dwExtraInfo`.
- [SetWindowDisplayAffinity](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwindowdisplayaffinity)
- [Desktop Duplication API](https://learn.microsoft.com/en-us/windows/win32/direct3ddxgi/desktop-dup-api)
- [Windows.Graphics.Capture screen capture](https://learn.microsoft.com/en-us/windows/uwp/audio-video-camera/screen-capture)
- [UI Automation](https://learn.microsoft.com/en-us/windows/win32/winauto/entry-uiauto-win32)
- [Windows application security](https://learn.microsoft.com/en-us/windows/security/application-security/): UAC and integrity levels.

## Linux

- [XDG ScreenCast portal](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.ScreenCast.html)
- [XDG RemoteDesktop portal](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.RemoteDesktop.html)
- [XDG GlobalShortcuts portal](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.GlobalShortcuts.html)
- [PipeWire](https://pipewire.org/)
- [AT-SPI2](https://gitlab.gnome.org/GNOME/at-spi2-core)
- [xdotool](https://github.com/jordansissel/xdotool)
- [ydotool](https://github.com/ReimuNotMoe/ydotool)
- [noVNC](https://github.com/novnc/noVNC)
- [x11vnc](https://github.com/LibVNC/x11vnc)
- [wayvnc](https://github.com/any1/wayvnc)

## Browsers and CDP

- [Chrome DevTools Protocol](https://chromedevtools.github.io/devtools-protocol/)
- [Page.startScreencast](https://chromedevtools.github.io/devtools-protocol/tot/Page/#method-startScreencast)
- [Playwright connectOverCDP](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp)
- [Playwright MCP](https://github.com/microsoft/playwright-mcp)
- [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp)
- [Stagehand](https://github.com/browserbase/stagehand)
- [browser-use](https://github.com/browser-use/browser-use)

## Containers and images

- [Docker Engine API](https://docs.docker.com/reference/api/engine/)
- [Multi-platform builds](https://docs.docker.com/build/building/multi-platform/)
- [Colima](https://github.com/abiosoft/colima)
- [Podman documentation](https://podman.io/docs)
- [Apple container](https://github.com/apple/container)
- [gVisor](https://gvisor.dev/docs/)
- [Syft](https://github.com/anchore/syft)

## Speech

- [Silero VAD](https://github.com/snakers4/silero-vad)
- [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx): streaming recognition, VAD, bilingual models.
- [SenseVoice](https://github.com/FunAudioLLM/SenseVoice)
- [whisper.cpp](https://github.com/ggml-org/whisper.cpp)
- [AudioWorklet (MDN)](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorklet)

## Memory infrastructure

- [pgvector](https://github.com/pgvector/pgvector)
- [ParadeDB documentation](https://docs.paradedb.com/)
- [SQLite FTS5](https://www.sqlite.org/fts5.html)
- [Node.js `node:sqlite`](https://nodejs.org/api/sqlite.html)
- [llama.cpp](https://github.com/ggml-org/llama.cpp)
- [Qwen3-Embedding-0.6B](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B)
- [bge-reranker-v2-m3](https://huggingface.co/BAAI/bge-reranker-v2-m3)
- Comparable systems:
  - [Graphiti](https://github.com/getzep/graphiti)
  - [Mem0](https://github.com/mem0ai/mem0)
  - [Letta](https://github.com/letta-ai/letta)
  - [Hindsight](https://github.com/hindsightai/hindsight)
  - [Mastra memory](https://mastra.ai/docs/memory/overview)

## Interaction design, performance and accessibility

- [Nielsen Norman Group: response times, the three important limits](https://www.nngroup.com/articles/response-times-3-important-limits/)
- [RAIL performance model](https://web.dev/articles/rail)
- [Interaction to Next Paint](https://web.dev/articles/inp)
- [WCAG 2.2](https://www.w3.org/TR/WCAG22/)
- [prefers-reduced-motion](https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion)
- [Google PAIR People + AI Guidebook](https://pair.withgoogle.com/guidebook/)
- [Microsoft HAX Toolkit](https://www.microsoft.com/en-us/haxtoolkit/)

## Security

- [OWASP Top 10 for LLM Applications](https://genai.owasp.org/llm-top-10/)
- The safety papers above, and the Google Chrome agentic security post.

## Antigravity

- [Rules and workflows](https://antigravity.google/docs/rules)
- [Skills](https://antigravity.google/docs/skills)
- [Agent Skills format](https://agentskills.io/)
