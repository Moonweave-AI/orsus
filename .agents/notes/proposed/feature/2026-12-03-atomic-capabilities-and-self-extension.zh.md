# Agent Note: 原子能力与自我扩展

Status: proposed

[English](2026-12-03-atomic-capabilities-and-self-extension.md) | 中文

## 问题

Agent 不能画图、渲染图表、查看自己的视觉输出、生成图像，也不能读懂带公式和表格的科学 PDF。领域工作依赖模型已有的知识，而不是已安装并经过验证的工具。Agent 缺少某项能力时，无法自己找到并申请它，只能由人修改配置。MCP 客户端面向较旧的协议版本，因此长时间运行的 MCP 调用会阻塞轮次，MCP 服务器也无法展示自己的视觉输出。迄今为止，每项新能力往往都带来一个新页面，而所有者已经明确第二阶段不再这样做。

## 提议

能力以小单元加入，按以下顺序选择：现有工具能执行该流程时，用 Agent Skill；已有维护中的服务器且无需 Session 策略时，用固定版本的 MCP 服务器并在 Agent 的环境中运行；需要 Session 事件、策略钩子、审批、预算计量或 Host 服务时，用 Cordis 原子插件；为某个领域组合以上各项时，用 bundle。原子插件拥有一个完整的能力接缝（Service Definition、Provider、Consumer），带经过校验的 `Config`，不带 UI。除非出现第二个使用方，它的 Service Definition 和工具族放在同一个包里。能力从不是一个新页面。

### 原子

- **`media`。** `ctx.media` 提供类型化的 `generateImage`、`editImage`、`upscale` 和 `synthesizeSpeech` 请求，以及工具 `image_generate`、`image_edit`、`speech_synthesize`。`media-cloud` 以子路径模块的形式包含 OpenAI、Google 以及 BFL 或 fal 适配器；`media-comfyui` 在 GPU 环境中运行 ComfyUI。输出作为附件保存，并以工具结果图像块返回，因此 Session 日志记录了模型看到的内容。费用计入 token 计量和预算。
- **`render`。** 一个 `render` 工具，以 `kind` 区分（Mermaid、Graphviz、D2、Vega-Lite、WaveDrom、SVG、HTML、LaTeX、PDF 页面、Excalidraw、matplotlib、plotly），在环境中运行，返回 PNG 或 SVG，出错时返回带行号和列号的结构化错误。同一个包提供 `look`，把文件、URL、渲染结果、PDF 页面或窗口作为图像块返回，并附带一个教授"渲染、查看、修正、再渲染"的技能。
- **文档解析。** MinerU、Docling 和 GROBID 作为 MCP 服务器在镜像中运行：输出带公式的 Markdown、裁剪后的图、解析后的表格、参考文献和引用上下文。解析后的文档按内容哈希在证据账本中建立索引。

### 协议

- **MCP 2026-07-28。** 客户端迁移到无状态核心，远程服务器使用 Client ID Metadata Documents。Tasks 扩展下的长时间调用成为 `ctx.jobs` 任务，Agent 之后用 `job_*` 工具收取结果。
- **MCP Apps。** `mcp-apps-host` 把 MCP App 的 UI 资源渲染为沙箱化的会话节点（非同源、严格 CSP、禁止顶层跳转）。领域可视化（回测图、分子、CAD 视图、波形）来自该领域的 MCP 服务器，因此 Cantilune 不提供领域页面。来自 App 的调用经过正常工具管线，并使用该 Session 的审批。
- **Agent Skills。** 技能加载器遵循 Agent Skills 规范。技能脚本在所绑定的环境中运行。第三方技能带有发布者、版本和摘要，启用前需要审查。
- **CloudEvents。** webhook、频道消息、连接器推送和信息源在进入职责准入前统一为 CloudEvents 1.0 信封，带来源、类型、主题、信任标签、去重键和跨来源聚类键。
- **A2A v1.0** 推迟到领域包完成之后。排期时作为新的 `a2a` 包实现；第一阶段的包保持删除状态。

### 自我扩展

- `capability-catalog` 为插件市场条目、带精选白名单的 MCP 注册表、技能、环境镜像和领域包建立索引。`capability_find(query, kind?)` 返回排序后的条目，含发布者、版本、权限、网络需求、费用说明和评测结果。
- `capability_request(entry, scope, reason)` 发起一个 `capability-install` 审批，并给出精确差异：安装什么、给哪个 Agent 或环境、需要哪些域名和凭据。获批后，`plugin-manager` 把它安装到申请 Agent 的 preset 或环境中（除非所有者另行选择，否则不装到整个部署），Session 在下一步收到新工具，并记录一条 `capability/installed` 事件。

### 新能力的权限控制

- 每个工具结果、召回的事实、被准入的消息和读取的文件都带信任标签。轮次记录自上一次人工验证输入以来影响过模型的最低信任级别，污染状态下派生出的工具参数带上该标签。`taint` 对敏感出口分类（对外发送、对外写入、放宽出站、使用凭据、安装能力、放宽环境、写入高于 `internal` 的记忆、他人可见的 Space 写入），并决定允许、审批或拒绝。Agent 总线信封携带发送方的污点。
- 新的操作类别：`environment-widen`、`environment-destroy`、`egress-widen`、`capability-install`、`media-generate`（预算内为常规）、`commerce-stage`（常规）、`external-send`、`calendar-accept`、`publish`、`deploy`、`hardware-flash`。`trade`、`payment`、`transfer` 和 `purchase-confirm` 属于永不允许类别。
- 审批沿用 v7 的两条路径。前台轮次通过 `ui-approval`、`SessionApprovalBar` 或 `ChannelApprovalBar` 内联展示审批，决定后轮次继续。无人值守的激活会创建一个带续接的收件箱条目；批准后，恰好执行一次所批准的操作，或恢复被挂起的激活。前台审批从不创建收件箱条目。
- OpenTelemetry GenAI span 覆盖模型调用、工具调用和 Agent 步骤。一个只追加的审计流记录审批、出站决定、安装、环境生命周期和接管。

## 考虑过的替代方案

**每项能力一个页面（图像工作室、图表编辑器、能力商店）。** 按所有者的第二阶段规则被否决：页面会增加导航，而模型已经通过工具使用能力，MCP Apps 也覆盖了视觉输出。

**每个厂商适配器、每个工具族各一个包。** 被否决：薄的 HTTP 适配器和只有一个使用方的工具族会一起变化；拆开只会增加包，却没有独立演进。

**允许 Agent 不经审批安装能力。** 被否决：安装会增加代码和网络访问，这是需要人来做的安全决定；Agent 的自由始终受审批约束。

**所有审批都走收件箱。** 根据 v7 的经验被否决：为实时轮次创建的收件箱草稿不会让被阻塞的轮次继续，只会留下无效条目。

**采用完整的 CaMeL 式解释器，分离控制流和数据流。** 第二阶段不采用：它需要一种受限的规划语言，而现有工具和模型都不使用这种语言。标签传播加敏感出口审批，在不修改 agent loop 的情况下提供大部分保护，审批仍是最后一道防线。

## 验收标准

- 快照 Session 展示图像生成、图像编辑、每种渲染类型及其语法错误报告，以及"渲染、查看、修正、再渲染"循环。
- 长时间的 MCP 工具调用在其轮次结束后由 `job_output` 收取；MCP App 在沙箱中渲染，并通过逃逸测试。
- 一个录制的 Session 找到缺失的能力、提出申请、获得批准，并在同一 Session 中使用新工具。
- 对抗测试中，经由记忆、Agent 总线和文件的信任洗白被污点拦截；批准一个来自心跳轮次的收件箱条目，操作恰好执行一次。
- 客户端路由表没有新增页面或导航入口。

## 风险

- 第三方 MCP 服务器和技能存在供应链风险；缓解措施是摘要固定、精选白名单、启用前审查，以及只在环境内执行。
- 标签传播无法证明不存在隐式信息流；模型仍可能被说服去选择一个有害但被允许的操作。
- 图像服务商经常更换模型和价格；适配器保持精简，价格来自配置。
- MCP 版本升级可能破坏依赖已弃用的 Roots、Sampling 或 Logging 行为的服务器。
