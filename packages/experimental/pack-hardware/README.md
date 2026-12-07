---
description: "Domain pack hardware: waveform VCD, SPICE raw, and FST inspection with MCP stdio server, KiCad ERC/DRC and Gerber/BOM validators, evidence-linked datasheet extraction and C register header generation, virtual-vs-flash safety classification, skills, role/duty templates, and evaluation suite."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-pack-hardware

English | [中文](README.zh.md)

## Summary

Domain pack hardware (circuits, EDA, embedded). Mounts `ctx.hardwarePack` with a VCD, SPICE raw, and FST waveform engine (also served over MCP stdio), KiCad CLI ERC/DRC JSON parsers with exact millimeter coordinates, Gerber and BOM consistency checks, a datasheet extractor that links every pin, rating, timing entry, and register bitfield to its source page in `ctx.evidence` and emits C register headers, role and duty templates, four Agent Skills, and an `autonomy` classifier that keeps virtual targets routine while gating physical flashing as `hardware-flash`. Choose it for agents designing or verifying RTL, circuits, PCBs, and embedded firmware.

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

### When to choose it

Choose this pack for agents that simulate RTL or analog circuits, inspect waveforms, review KiCad schematics and PCB layouts, extract component datasheet registers, or build and test embedded firmware. Add `@moonweaveai/cantilune-experimental-pack-hardware/cordis.patch.yml` to the agent profile; `autonomy`, `skills`, and `evidence` integrate automatically when mounted. List `@moonweaveai/cantilune-experimental-pack-hardware/suite` in the `suites` of `@moonweaveai/cantilune-experimental-bench` to run the pack evaluation.

### Capability table

| Capability | Where | Status |
|---|---|---|
| Waveform parser and analysis | `src/waveform/` | IEEE 1364 VCD, SPICE ASCII/binary `.raw`, FST adapter port, setup/hold margin, delay, frequency, transition windows, WaveDrom JSON export |
| Waveform MCP stdio server | `src/waveform/mcp-server.ts`, `lib/mcp-server.js` | 7 read-only MCP tools (`waveform_open`, `waveform_list_signals`, `waveform_find_transitions`, `waveform_measure_setup_hold`, `waveform_measure_delay`, `waveform_measure_frequency`, `waveform_export_wavedrom`) |
| KiCad ERC/DRC and fabrication checks | `src/kicad/` | KiCad CLI ERC and DRC JSON parsers with millimeter `(x, y)` coordinates, nets, and severities; Gerber layer completeness and BOM CSV validators |
| Datasheet extraction and C header emitter | `src/datasheet/` | Parses S2-10 Markdown/tables for pinouts, abs-max/recommended ratings, timing, and register bitfields with page evidence locators and `#define` C headers |
| Action-class safety classifier | `src/safety.ts`, `src/index.ts` | Virtual simulators/EDA (`qemu`, `renode`, `verilator`, `iverilog`, `yosys`, `ngspice`, `xyce`, `kicad-cli`) are routine; physical USB/serial/JTAG flashing is `hardware-flash` |
| Role and duty templates | `src/templates.ts` | `hardware-verification-engineer` charter (`merge-deploy: 0`), `hardware-regression-patrol` and `hardware-pcb-release-check` duties |
| Bundled Agent Skills | `skills/` | `waveform-triage`, `kicad-review`, `datasheet-extract`, `embedded-sim-and-flash` |
| Environment image and toolchain | `image/Dockerfile`, `pixi.toml` | Zephyr SDK, PlatformIO, Renode, QEMU, Yosys, Verilator, Icarus Verilog, KiCad CLI, ngspice, Xyce; Python EDA tools via `pixi` |
| Profile overlay | `cordis.patch.yml` | Inserts `@moonweaveai/cantilune-experimental-pack-hardware` |
| Evaluation suite | `eval/`, `src/suite.ts` | 5 deterministic keyless tasks: VerilogEval RTL, EmbedGym firmware, KiCad ERC/DRC, seeded waveform setup violation, and datasheet C register header |

### Configuration

`Config` fields control waveform byte/signal/event ceilings, default transition half-window, WaveDrom sample limits, KiCad/datasheet report size limit, required Gerber layers, flash tool and shell command patterns, virtual simulator command patterns, inspected shell tool names and argument keys, and the C register header include-guard prefix. Every field is validated at load; an invalid setting throws `PACK_HARDWARE_CONFIG` before anything registers.

### Latest evaluation results

Keyless unit and deterministic suite verification passed all 5 tasks in `eval/tasks.json` (VerilogEval synchronous counter, EmbedGym GPIO IRQ handler, KiCad ERC/DRC coordinate triage, seeded setup-time violation detection at `25000 ps` with `-300 ps` margin, and `TMP420_SPI` datasheet C register header generation). Live container image builds and model-in-the-loop `bench` runs are not yet recorded.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`WaveformServiceImpl` normalizes VCD timestamps via `$timescale` and SPICE transient seconds (`* 1e12`) into picoseconds so transition searches, setup/hold checks, propagation delays, frequencies, and WaveDrom exports operate uniformly across digital and analog traces. Binary FST dumps are detected by extension and header signature and delegated to a registered `FstAdapterPort`. `parseKicadErcReport` and `parseKicadDrcReport` validate KiCad CLI JSON with Zod, convert `mils` or `in` to millimeters, and extract net and reference tags from item payloads. `parseDatasheetMarkdown` tracks page markers (`<!-- page: N -->`, `[Page N]`, or `Page` columns), rejects overlapping bitfields, links every value to an `EvidenceLocator` committed through `recordDatasheetEvidence`, and feeds `generateRegisterHeader`. `evaluateHardwareCallSafety` checks physical flash patterns before virtual target patterns so chained commands never downgrade a flash operation. `src/suite.ts` loads `eval/manifest.json` synchronously to avoid module-scope `await`.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Writing a domain pack](../../../docs/cookbook/writing-a-domain-pack.md): the pack layout and how to extend this scaffold.
- [Bench runner subsystem](../../../docs/subsystems/bench.md): suites, thresholds, and the cost cap.
- [Autonomy matrix](../autonomy/README.md): sensitive action classes including `hardware-flash`.
- [Evidence ledger](../evidence/README.md): content-addressed sources and page citations.

<a id="model-experience"></a>
## Model Experience

### Waveform MCP tools

#### What the model sees

When the bundled `lib/mcp-server.js` runs as an MCP server, the model receives seven read-only tools (`waveform_open`, `waveform_list_signals`, `waveform_find_transitions`, `waveform_measure_setup_hold`, `waveform_measure_delay`, `waveform_measure_frequency`, `waveform_export_wavedrom`). Each call returns compact JSON or a structured error message prefixed by its `PackHardwareErrorCode`.

#### Token effect

The seven tool schemas add roughly 900 tokens to the MCP tool block when the server is enabled. Query results stay bounded by configured signal, window, and WaveDrom sample ceilings.

#### KV Cache effect

MCP tool definitions join the tool block once at server startup; query responses append to the Session without altering earlier messages.

### Bundled hardware skills

#### What the model sees

Four skills (`waveform-triage`, `kicad-review`, `datasheet-extract`, `embedded-sim-and-flash`) appear in the skill list when `ctx.skills` is mounted, guiding waveform debugging, PCB release verification, evidence-linked datasheet extraction, and virtual-first embedded execution.

#### Token effect

The four skill listings add roughly 220 tokens; individual skill bodies (~250 tokens each) load only when the model invokes them.

#### KV Cache effect

Skill listings register once on plugin mount and loaded skill bodies append to the Session without invalidating earlier prefixes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Binary FST decoding needs an adapter port.** Built-in parsing covers IEEE 1364 VCD and SPICE ASCII/binary `.raw`; FST files require registering an `FstAdapterPort` or converting with `fst2vcd`.
- **Placeholder image digest.** `eval/manifest.json` references `cantilune/pack-hardware` with an all-zero digest until the container image is built and published.
- **No committed `pixi.lock`.** Run `pixi lock` in a Linux environment with `pixi` installed before building the production image.
- **Keyless evaluation only.** Model-in-the-loop `bench` scores against live containers have not been recorded yet.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
