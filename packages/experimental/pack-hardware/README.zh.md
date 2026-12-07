---
description: "硬件领域包：含 VCD、SPICE raw 与 FST 波形解析及 MCP stdio 服务器、KiCad ERC/DRC 与 Gerber/BOM 校验器、带证据页码的数据手册提取与 C 寄存器头文件生成器、虚拟仿真与物理烧录安全分类器、技能、角色/职责模板与评测套件。"
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-pack-hardware

[English](README.md) | 中文

## 概述

硬件领域包（电路、EDA、嵌入式）。挂载 `ctx.hardwarePack`，提供 VCD、SPICE raw 与 FST 波形引擎（同时提供 MCP stdio 服务器）、带毫米级坐标的 KiCad CLI ERC/DRC JSON 解析器、Gerber 与 BOM 一致性校验器、把每个引脚、额定值、时序项和寄存器位域关联到 `ctx.evidence` 源页码并生成 C 寄存器头文件的数据手册提取器、角色与职责模板、四个智能体技能，以及将虚拟目标判为例行操作、物理烧录判为 `hardware-flash` 的 `autonomy` 分类器。适用于设计或验证 RTL、电路、PCB 与嵌入式固件的智能体。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 何时选用

适用于需要仿真 RTL 或模拟电路、排查波形、审查 KiCad 原理图与 PCB 布局、提取器件数据手册寄存器，或构建与测试嵌入式固件的智能体。把 `@moonweaveai/cantilune-experimental-pack-hardware/cordis.patch.yml` 加入智能体配置；挂载 `autonomy`、`skills` 与 `evidence` 时会自动集成。在 `@moonweaveai/cantilune-experimental-bench` 的 `suites` 中列出 `@moonweaveai/cantilune-experimental-pack-hardware/suite` 即可运行本包评测。

### 能力表

| 能力 | 位置 | 状态 |
|---|---|---|
| 波形解析与分析 | `src/waveform/` | IEEE 1364 VCD、SPICE ASCII/二进制 `.raw`、FST 适配器端口、建立/保持裕量、传播延迟、频率、跳变窗口、WaveDrom JSON 导出 |
| 波形 MCP stdio 服务器 | `src/waveform/mcp-server.ts`、`lib/mcp-server.js` | 7 个只读 MCP 工具（`waveform_open`、`waveform_list_signals`、`waveform_find_transitions`、`waveform_measure_setup_hold`、`waveform_measure_delay`、`waveform_measure_frequency`、`waveform_export_wavedrom`） |
| KiCad ERC/DRC 与制板校验 | `src/kicad/` | 带毫米 `(x, y)` 坐标、网络名与严重级别的 KiCad CLI ERC/DRC JSON 解析器；Gerber 完整层校验与 BOM CSV 校验 |
| 数据手册提取与 C 头文件生成 | `src/datasheet/` | 解析 S2-10 Markdown/表格中的引脚、绝对最大/推荐工作额定值、时序表与寄存器位域，附页码证据定位并输出 `#define` C 头文件 |
| 动作类别安全分类器 | `src/safety.ts`、`src/index.ts` | 虚拟仿真/EDA 工具（`qemu`、`renode`、`verilator`、`iverilog`、`yosys`、`ngspice`、`xyce`、`kicad-cli`）为例行；USB/串口/JTAG 物理烧录为 `hardware-flash` |
| 角色与职责模板 | `src/templates.ts` | `hardware-verification-engineer` 章程（`merge-deploy: 0`）、`hardware-regression-patrol` 与 `hardware-pcb-release-check` 职责 |
| 内置智能体技能 | `skills/` | `waveform-triage`、`kicad-review`、`datasheet-extract`、`embedded-sim-and-flash` |
| 环境镜像与工具链 | `image/Dockerfile`、`pixi.toml` | Zephyr SDK、PlatformIO、Renode、QEMU、Yosys、Verilator、Icarus Verilog、KiCad CLI、ngspice、Xyce；通过 `pixi` 提供 Python EDA 工具 |
| 配置补丁 | `cordis.patch.yml` | 插入 `@moonweaveai/cantilune-experimental-pack-hardware` |
| 评测套件 | `eval/`、`src/suite.ts` | 5 个确定性无密钥任务：VerilogEval RTL、EmbedGym 固件、KiCad ERC/DRC、植入建立时间违例检测与数据手册 C 寄存器头文件 |

### 配置

`Config` 字段控制波形字节/信号/事件上限、默认跳变半窗口、WaveDrom 采样限制、KiCad/数据手册报告大小上限、必需的 Gerber 层、烧录工具与 shell 命令正则、虚拟仿真命令正则、受检 shell 工具名与参数键，以及 C 寄存器头文件包含保护前缀。所有字段在加载时校验；无效配置在任何注册发生前抛出 `PACK_HARDWARE_CONFIG`。

### 最新评测结果

无密钥单元测试与确定性套件验证通过了 `eval/tasks.json` 中的全部 5 个任务（VerilogEval 同步计数器、EmbedGym GPIO 中断处理函数、KiCad ERC/DRC 坐标定位、在 `25000 ps` 检出 `-300 ps` 裕量的植入建立时间违例，以及 `TMP420_SPI` 数据手册 C 寄存器头文件生成）。容器镜像实测构建与带模型的 `bench` 运行尚无记录。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节 — 点击展开</summary>

`WaveformServiceImpl` 通过 `$timescale` 归一化 VCD 时间戳并将 SPICE 瞬态秒数（`* 1e12`）换算为皮秒，使跳变检索、建立/保持时间检查、传播延迟、频率与 WaveDrom 导出在数字与模拟波形上统一运行。二进制 FST 转储通过扩展名与文件头签名识别并委托给已注册的 `FstAdapterPort`。`parseKicadErcReport` 与 `parseKicadDrcReport` 用 Zod 校验 KiCad CLI JSON，将 `mils` 或 `in` 换算为毫米并提取条目中的网络与位号。`parseDatasheetMarkdown` 追踪页码标记（`<!-- page: N -->`、`[Page N]` 或 `Page` 列），拒绝重叠位域，为每条数据关联经 `recordDatasheetEvidence` 写入的 `EvidenceLocator` 并交给 `generateRegisterHeader`。`evaluateHardwareCallSafety` 优先匹配物理烧录模式，保证链式命令不会把烧录降级为虚拟例行操作。`src/suite.ts` 同步加载 `eval/manifest.json` 以避免模块级 `await`。

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [编写领域包](../../../docs/cookbook/writing-a-domain-pack.zh.md)：领域包的布局，以及如何扩展本脚手架。
- [基准运行器子系统](../../../docs/subsystems/bench.zh.md)：套件、阈值和成本上限。
- [自治矩阵](../autonomy/README.zh.md)：含 `hardware-flash` 在内的敏感动作类别。
- [证据账本](../evidence/README.zh.md)：内容寻址来源与页码引用。

<a id="model-experience"></a>
## 模型体验

### 波形 MCP 工具

#### 模型看到什么

当内置的 `lib/mcp-server.js` 作为 MCP 服务器运行时，模型获得七个只读工具（`waveform_open`、`waveform_list_signals`、`waveform_find_transitions`、`waveform_measure_setup_hold`、`waveform_measure_delay`、`waveform_measure_frequency`、`waveform_export_wavedrom`）。每次调用返回紧凑 JSON 或以 `PackHardwareErrorCode` 为前缀的结构化错误消息。

#### Token 影响

启用该服务器时，七个工具定义约向 MCP 工具块增加 900 个 token。查询结果受已配置的信号数、窗口与 WaveDrom 采样上限约束。

#### KV 缓存影响

MCP 工具定义在服务器启动时一次性加入工具块；查询结果追加到会话末尾，不改动先前消息。

### 内置硬件技能

#### 模型看到什么

挂载 `ctx.skills` 时，技能列表中会出现四个技能（`waveform-triage`、`kicad-review`、`datasheet-extract`、`embedded-sim-and-flash`），分别指导波形排查、PCB 发布评审、带证据的数据手册提取与虚拟优先的嵌入式执行流程。

#### Token 影响

四条技能目录约增加 220 个 token；各技能正文（约 250 token）仅在模型主动调用时加载。

#### KV 缓存影响

技能目录在插件挂载时注册一次，加载后的技能正文追加到会话末尾，不破坏已有提示前缀。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- **二进制 FST 解码需要适配器端口。** 内置解析器覆盖 IEEE 1364 VCD 与 SPICE ASCII/二进制 `.raw`；FST 文件需要注册 `FstAdapterPort` 或先用 `fst2vcd` 转换。
- **镜像摘要为占位值。** 在容器镜像构建并发布前，`eval/manifest.json` 以全零摘要引用 `cantilune/pack-hardware`。
- **尚未提交 `pixi.lock`。** 构建生产镜像前请在安装有 `pixi` 的 Linux 环境中运行 `pixi lock`。
- **仅完成无密钥评测。** 尚未记录针对真实容器的模型参与 `bench` 得分。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 — 点击展开</summary>

无。

</details>
