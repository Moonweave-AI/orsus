# Agent Note: 研究引擎、证据与领域包

Status: proposed

[English](2026-12-03-research-engines-evidence-and-domain-packs.md) | 中文

## 问题

Agent 产出数字、引用和科学结论时，没有记录每一项的来源。长期研究工作没有持久的结构：真实的研究会回溯——实验推翻了问题设定、审稿人要求补充基线、编译出的 PDF 图被裁切——但没有任何机制描述这些跳转。一次干净的 LaTeX 编译就被当作完成，即使其中有未定义的引用或无法看清的图。在 AI 研究、算法、量化金融、科学与生物、设计、建造、软件系统和硬件方面的领域能力，依赖模型记住了什么，而不是已安装、经过验证的工具。回测还可能通过搜索和记忆泄露未来的事实。

## 提议

### 记忆 v2 与证据

- `ctx.memory` 在一个服务中提供四种记忆（情景记忆、语义事实、链接到已学技能的程序性记忆，以及作为文件保存在 Agent 环境中的工作笔记），按问题编译的召回（在 token 预算内返回一个包含矛盾信息的编译包），作为心跳维护项的整合，以及考虑信任级别的矛盾处理。召回结果把信任标签带入轮次的污点状态。
- `evidence` 是一个结论账本。结论（`fact`、`number`、`citation`、`result`、`hypothesis`）带有来源、状态（`supported`、`contradicted`、`unverified`、`retracted`）、验证器和置信度。来源包括 URL、DOI、arXiv 编号、文件、Session 事件、数据集和实验运行。
- 每次实验运行记录一个溯源元组：代码提交或补丁哈希、环境镜像摘要、锁文件哈希、随机种子、命令、数据集哈希和指标产物哈希。元组不完整的运行不能支撑 `result` 结论。
- 导出格式：PROV-O JSON-LD、RO-Crate、BibTeX 和 CSL JSON。

### 文献漏斗（`scholar`）

- `scholar` 是一个带缓存和限速的客户端，覆盖 OpenAlex、Semantic Scholar、Crossref、arXiv、Europe PMC 与 PubMed、OpenReview、DBLP、Hugging Face 论文、Unpaywall（DOI 查询）和 Zotero，以 `ctx.scholar` 和 MCP 服务器的形式提供。
- 心跳的检查和学习轮次通过 `feed-collector` 关注 arXiv 分类、OpenReview 会议、作者与引用提醒、Hugging Face 论文以及博客和 X 信息流，按当前研究活动和所有者兴趣为论文打分，高分论文发送简短的 `notify` 摘要。
- 选中的论文优先获取 arXiv 的 TeX 源码，否则获取 PDF，再解析为带公式的 Markdown、裁剪后的图、表格、参考文献和引用上下文。每篇论文成为 Space 文献数据库中的一行，其实证结论连同页码、章节、图或表的定位进入账本。

### 研究循环（`research-loop`）

一项研究活动是一张持久的状态图，存放在 Space 和 `campaign` 存储域中，通过工作流引擎、后台任务、子 Agent 和环境执行。节点类型：`frame`（问题、标准、预算、检查点、可选的时间截止点）、`survey`、`hypothesis`（通过两两比较与批评的锦标赛排序）、`experiment`（在分支环境中运行的任务，基线和消融是必需的类型，由评估器打分）、`analysis`、`manuscript-section`、`review` 和 `checkpoint`（人的决定；研究活动无人值守，因此检查点是带续接的收件箱条目）。

除了向前推进，还有以下转移操作：

- `pivot_framing`：当结果推翻问题设定或揭示出更强的效应时，修改或分出新的问题。被推翻的路径作为负结果节点保留，之后的搜索会排除它。
- `spawn_ablation_from_manuscript`：当某一节需要缺失的基线、检验或消融时，挂起该节，派发实验节点，在经过验证的结果到达后恢复写作。
- `targeted_literature_probe`：任何节点都可以发起一次小范围的文献或代码检索，并带着结果继续。
- `retract`：撤回被取代或失败的运行所支撑的结论，并把依赖它们的章节标记为过期。

论文规则：

- 数字只来自数据：分析脚本根据经过验证的证据记录生成 LaTeX 宏和表格片段；如果表格或核心结论里出现未关联的字面数字，或引用了已撤回的运行，`latex-claim-consistency` 验证器会让构建失败。
- 每次构建都执行编译、渲染、查看、批评、修改，直到达到阈值或迭代预算用尽：编译日志检查（没有未定义的引用或文献、没有缺失字形、溢出盒子数量受限、符合目标会议的页数限制和样式）、用 `render(pdf-page)` 和 `look` 逐页做视觉检查，以及分别负责创新性、方法与统计、证明与公式、行文的独立审稿子 Agent。
- 发布打包是 `publish` 操作，始终需要人批准：arXiv 包会展平输入文件、包含 `.bbl`、只包含被引用的图，并删除所有 LaTeX 注释，且要在兼容 arXiv 的 TeX Live 镜像中验证能编译；一个带锁文件、脚本、许可证以及模型和数据集卡片的干净复现仓库；一个 RO-Crate。发布目标是 arXiv、GitHub、Hugging Face Hub、OpenReview 和 Zenodo；Zotero 写入单独审批。

研究活动或回测可以设定 `asOf` 截止时间。它作为记录在日志中的上下文注入，并由研究活动的工具钩子执行：记忆召回使用其按时间查询，`scholar` 按发表日期过滤，行情数据适配器返回时点数据，网页搜索和抓取只限截止时间之前带日期的存档快照，否则拒绝，没有日期的结果被丢弃。报告要写明截止时间，因为模型的训练数据仍可能包含之后的事实。

### 其他引擎

- `deep-research`：拆分子问题、广度优先搜索、阅读、带摘录的结论提取、用独立来源验证，以及拒绝无依据引用的引用验证器。
- `verify`：可执行检查、评分标准评审、跨模型审查、形式化检查（Lean 4 与 Mathlib、Z3、SymPy）、数据检查（结构、单位、前视偏差和幸存者偏差）以及 LaTeX 检查。结果是设置了 `verifier` 的结论。
- `evolve`：评估器引导的程序搜索，种群保存在环境中。评估器按性质测试、差分对照、`perf stat` 指令数和 cgroup 下的峰值 RSS 排序，而不是按墙钟时间。
- `harness-learning`：挖掘失败或代价高的轮次，提取评测用例，提出技能修改，用评测集和回归集把关，只有不退化的修改在人工批准后才发布。它从不修改 agent loop 或插件。

### 领域包

领域包是声明式的 bundle：`cordis.patch.yml`、技能、角色与职责模板、只含系统工具的镜像层、按摘要固定的 MCP 服务器、共享缓存上的 `pixi` 或 `uv` 锁文件、其敏感工具的操作类别、带阈值的评测集，以及可选的 MCP Apps。共九个包：

| 包 | 要点 | 敏感操作 |
|---|---|---|
| `pack-ai-research` | PyTorch、MLflow、Optuna、Hugging Face CLI、带会议样式的 TeX Live；研究循环、evolve、编程子 Agent | `publish`、向他人仓库提 PR |
| `pack-algorithms` | 带 sanitizer 的 C++23、Rust、`perf`、Valgrind、OR-Tools、HiGHS、SCIP、Z3、Kissat、CaDiCaL；差分对照 | 仅文件写入 |
| `pack-finance` | Qlib、vectorbt、LEAN、OpenBB；SEC EDGAR、FRED、AKShare、Baostock，可选 Tushare、Polygon 或 Databento，CCXT 公开数据，全部只读；时间截止 | 交易、付款和转账属于永不允许类别；带交易权限的交易所密钥在加载时被拒绝 |
| `pack-science` | RDKit、Biopython、Scanpy、Bioconductor、Nextflow、Lean 与 Mathlib 的 `pixi` 锁文件；NCBI Entrez、UniProt、RCSB PDB、AlphaFold DB、ChEMBL、Reactome、ClinicalTrials.gov，序列和结构哈希记入账本 | 实验仪器不在范围内 |
| `pack-design` | `media`、`render`、`look`、Penpot MCP（所有者有 Dev 席位时用 Figma）、设计令牌、无障碍检查 | 发布到共享设计文件 |
| `pack-build` | CadQuery 或 build123d、FreeCAD、OpenSCAD、IfcOpenShell、Blender、轻量有限元分析 | 为真实设计盖章不在范围内 |
| `pack-systems` | OpenTofu 或 Terraform、kubectl、kind、Helm、OpenTelemetry、Grafana | `apply`、`deploy`、`push` |
| `pack-hardware` | Zephyr、PlatformIO、Renode、QEMU、Yosys、Verilator、Icarus、KiCad CLI、ngspice、Xyce；用于 VCD、FST 和 SPICE 波形的 MCP 服务器；结构化的 ERC 和 DRC 结果；把数据手册提取为引脚、极限参数、时序和寄存器头文件的技能 | `hardware-flash` 需要按 Session 审批；虚拟目标属于常规 |
| `pack-life` | 见[积极心跳与日常生活](2026-12-03-positive-heartbeat-and-daily-life.zh.md) | `external-send`、`calendar-accept` |

最先运行端到端研究活动的两组包是 `pack-ai-research` 加 `pack-algorithms`，以及 `pack-finance`。

### 评测（`bench`）

基准测试运行器以子路径模块的形式包含各个测试集，通过 headless profile 在全新的临时环境中运行，按运行、任务、模型和包版本连同费用保存结果，并在退化超出容差时阻止合并。测试集包括 SWE-bench Verified、OSWorld-Verified、WebArena 或 BrowserGym、tau-bench、AgentDojo、MLE-bench lite、PaperBench、ScienceAgentBench、BrowseComp-Plus、LongMemEval-S、LoCoMo、ProAgentBench、LiveCodeBench 或 ALE-Bench、VerilogEval 或 RTLLM，以及每个领域包自己的评测集。目标来自 Cantilune 自己的首次基线，而不是公开发布的数字。夜间运行不超出所有者的花费上限。

## 考虑过的替代方案

**线性研究流水线（设定、调研、假设、实验、分析、写作、审阅）。** 被否决：它无法表示转向、由审稿驱动的实验或中途的文献检查，而这些正是研究的常态。

**让模型把数字写进论文，事后再检查。** 被否决：事后检查无法区分正确的数字和看似合理的数字；由证据记录生成数字则根本消除了这种可能。

**用外部工作流服务器（Temporal 或类似系统）承载研究活动。** 被否决：Session 日志、后台任务、存储域和 Space 已经提供持久状态，第二套持久化底座会把记录分裂成两份。

**云系统和硬件共用一个系统包。** 被否决：两者的工具链和评测互不重叠，一个镜像会同时背上两者。

**把科学工具栈构建进镜像。** 被否决，理由与 [Agent 执行环境](../architecture/2026-12-03-agent-environments.zh.md)中关于镜像大小和更新代价的说明相同。

**采用公开发布的基准数字作为目标。** 被否决：许多数字是自行报告的，且相互矛盾；Cantilune 自己的基线可以在其各版本之间比较。

## 验收标准

- 一个录制的研究活动从文献摄入一直运行到经过编译和视觉检查的论文以及发布包，覆盖每种转移操作，论文中的每个数字都来自生成的宏，并关联到溯源元组完整的运行。
- 预置的缺陷都被发现：结果表中的字面数字、未定义的引用、被裁切的图、arXiv 包中残留的 LaTeX 注释、回测中截止时间之后的来源。
- 证据导出能通过 JSON-LD 和 RO-Crate 校验。
- 每个领域包都能从插件市场安装，并达到其评测阈值。
- 基准测试集每晚在花费上限内运行，一次预置的退化阻止了合并。

## 风险

- 自主研究可能产出自信但错误的发现；检查点、验证器和"未验证"标签限制了这一点，发布始终需要人。
- 时点隔离无法去除模型训练数据中的知识；报告必须说明这一点。
- 金融和科学输出可能被误当作建议或已验证的结果；永不允许的交易与付款、证据标签和报告免责声明用于应对这一点。
- 基准测试花钱也花时间；测试集按上限确定子集大小运行。
- 九个领域包增加了维护量；领域包保持声明式和实验状态，退出报告建议保留哪些。
