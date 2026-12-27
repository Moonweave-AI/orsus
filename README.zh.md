<a id="top-orsus"></a>

<div align="center">

<p><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/hero-dark.webp"><img src="docs/assets/readme/team/hero.webp" alt="Orsus · One Orsus. All your work." width="100%"></picture></p>

# <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/orsus-dark.svg"><img src="docs/assets/readme/team/orsus.svg" alt="" valign="middle" width="44"></picture> Orsus

[English](README.md) | 中文

<p>
<a href="https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-macos-arm64.dmg" title="macOS · Apple Silicon · v0.2.0-beta.5"><img src="docs/assets/readme/team/get-macos.png" alt="下载 macOS · Apple Silicon" width="164"></a>
<a href="https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-windows-x64.exe" title="Windows · x64 · v0.2.0-beta.5"><img src="docs/assets/readme/team/get-windows.png" alt="下载 Windows · x64" width="164"></a>
<a href="https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-linux-x64.AppImage" title="Linux · x64 · AppImage · v0.2.0-beta.5"><img src="docs/assets/readme/team/get-linux.png" alt="下载 Linux · x64 · AppImage" width="164"></a>
</p>

<p><sub><a href="https://github.com/Moonweave-AI/orsus/releases/tag/v0.2.0-beta.5">桌面预览版 v0.2.0-beta.5</a>　·　<a href="#download">其他架构</a>　·　<a href="#run-from-source">启动网页版</a></sub></p>

**在 Orsus，AI 也有自己的工位。**

</div>

<p align="center">给搭档们各配一台虚拟桌面。它们查资料、跑程序，你继续写稿，谁也不用抢鼠标。</p>

<p align="center">Orsus 是一个开源的 AI 协作空间，桌面和网页上都能用。在同一个群里 @ Claude Code、Codex 和 Gemini CLI，在看板上分好工。打开集群就能看到全队进度，点开任务还能查到每一次工具调用。几周后再回来，顺着记忆图谱就能找到当初做决定的那段讨论。</p>

<!-- orsus-film:begin -->

<p align="center"><a href="docs/assets/readme/team/poster.webp" title="放大首页"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/poster-dark.webp"><img src="docs/assets/readme/team/poster.webp" alt="Orsus 首页，正在进行的工作、需要确认的请求和空闲的智能体。" width="100%"></picture></a></p>

<!-- orsus-film:end -->

<p align="center"><a href="#what-orsus-does">功能</a> · <a href="#compare">工具对比</a> · <a href="#support">支持体系</a> · <a href="#download">安装</a> · <a href="#progress">当前进展</a> · <a href="#dev-log">Dev Log</a> · <a href="#moonweave">更多项目</a> · <a href="#together">一起做 Orsus</a></p>

<p align="center"><img src="docs/assets/readme/team/section-1.webp" alt="" width="100%"></p>

## Features · 功能 <a id="what-orsus-does"></a>

### 组队与分工

<table>
<tr>
<td width="39%" valign="middle">
<sub>消息</sub>
<h4>把会话带进群聊</h4>
<p>想听听另一位搭档的意见？在群里 @ 它，附上刚才的工作会话。原文就在手边，省得从头再讲一遍。</p>
</td>
<td width="61%" valign="middle"><a href="https://github.com/Moonweave-AI/orsus/blob/main/docs/assets/readme/messages.png" title="打开静态大图"><picture><source media="(prefers-color-scheme: dark) and (prefers-reduced-motion: no-preference)" srcset="docs/assets/readme/messages-dark.webp"><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/messages-dark.png"><source media="(prefers-color-scheme: light) and (prefers-reduced-motion: no-preference)" srcset="docs/assets/readme/messages.webp"><source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/messages.png"><img src="docs/assets/readme/messages.webp" alt="消息 · 把会话带进群聊" width="100%"></picture></a></td>
</tr>
<tr>
<td width="39%" valign="middle">
<sub>智能体集群 · CLI</sub>
<h4>一个问题，两种解法</h4>
<p>Claude Code 和 Codex 可以各试一条路。在集群里并排看进度，点进任何一次工具调用，就知道它试过什么。</p>
</td>
<td width="61%" valign="middle"><a href="https://github.com/Moonweave-AI/orsus/blob/main/docs/assets/readme/cli-agents.png" title="打开静态大图"><picture><source media="(prefers-color-scheme: dark) and (prefers-reduced-motion: no-preference)" srcset="docs/assets/readme/cli-agents-dark.webp"><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/cli-agents-dark.png"><source media="(prefers-color-scheme: light) and (prefers-reduced-motion: no-preference)" srcset="docs/assets/readme/cli-agents.webp"><source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/cli-agents.png"><img src="docs/assets/readme/cli-agents.webp" alt="智能体集群 · CLI · 一个问题，两种解法" width="100%"></picture></a></td>
</tr>
<tr>
<td width="39%" valign="middle">
<sub>项目 · 目标 · 日历</sub>
<h4>这周还来得及吗？</h4>
<p>在看板上找出还没开工的任务，切到时间线看看离截止日期还有几天。再翻翻日历，给它们留个下午。</p>
</td>
<td width="61%" valign="middle"><a href="https://github.com/Moonweave-AI/orsus/blob/main/docs/assets/readme/work.png" title="打开静态大图"><picture><source media="(prefers-color-scheme: dark) and (prefers-reduced-motion: no-preference)" srcset="docs/assets/readme/work-dark.webp"><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/work-dark.png"><source media="(prefers-color-scheme: light) and (prefers-reduced-motion: no-preference)" srcset="docs/assets/readme/work.webp"><source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/work.png"><img src="docs/assets/readme/work.webp" alt="项目 · 目标 · 日历 · 这周还来得及吗？" width="100%"></picture></a></td>
</tr>
</table>

### 工具与设备

<table>
<tr>
<td width="39%" valign="middle">
<sub>应用 · 技能 · MCP</sub>
<h4>资料留在熟悉的地方</h4>
<p>代码在 GitHub，笔记在 Joplin。接好账号，搭档就能在你允许的范围里查阅。自己的工具也可以通过 MCP 接进来。</p>
</td>
<td width="61%" valign="middle"><a href="https://github.com/Moonweave-AI/orsus/blob/main/docs/assets/readme/plugins.png" title="打开静态大图"><picture><source media="(prefers-color-scheme: dark) and (prefers-reduced-motion: no-preference)" srcset="docs/assets/readme/plugins-dark.webp"><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/plugins-dark.png"><source media="(prefers-color-scheme: light) and (prefers-reduced-motion: no-preference)" srcset="docs/assets/readme/plugins.webp"><source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/plugins.png"><img src="docs/assets/readme/plugins.webp" alt="应用 · 技能 · MCP · 资料留在熟悉的地方" width="100%"></picture></a></td>
</tr>
<tr>
<td width="39%" valign="middle">
<sub>设备</sub>
<h4>给它一台自己的电脑</h4>
<p>你在本机写稿，它在独立的容器桌面上忙自己的事。要用服务器，给这次会话选一台 SSH 主机就好。</p>
</td>
<td width="61%" valign="middle"><a href="https://github.com/Moonweave-AI/orsus/blob/main/docs/assets/readme/devices.png" title="打开静态大图"><picture><source media="(prefers-color-scheme: dark) and (prefers-reduced-motion: no-preference)" srcset="docs/assets/readme/devices-dark.webp"><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/devices-dark.png"><source media="(prefers-color-scheme: light) and (prefers-reduced-motion: no-preference)" srcset="docs/assets/readme/devices.webp"><source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/devices.png"><img src="docs/assets/readme/devices.webp" alt="设备 · 给它一台自己的电脑" width="100%"></picture></a></td>
</tr>
<tr>
<td width="39%" valign="middle">
<sub>工作会话</sub>
<h4>就着这一行聊</h4>
<p>看代码时有个疑问，随手开一段侧聊。改动前后的差别、执行过的命令和输出，都留在原来的会话里。</p>
</td>
<td width="61%" valign="middle"><a href="https://github.com/Moonweave-AI/orsus/blob/main/docs/assets/readme/sessions.png" title="打开静态大图"><picture><source media="(prefers-color-scheme: dark) and (prefers-reduced-motion: no-preference)" srcset="docs/assets/readme/sessions-dark.webp"><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/sessions-dark.png"><source media="(prefers-color-scheme: light) and (prefers-reduced-motion: no-preference)" srcset="docs/assets/readme/sessions.webp"><source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/sessions.png"><img src="docs/assets/readme/sessions.webp" alt="工作会话 · 就着这一行聊" width="100%"></picture></a></td>
</tr>
<tr>
<td width="39%" valign="middle">
<sub>电脑操作</sub>
<h4>随时接过鼠标</h4>
<p>填到需要你核对的那一栏，直接接管它正在用的标签页。你也可以看它一步步操作桌面，随时叫停。</p>
</td>
<td width="61%" valign="middle"><a href="https://github.com/Moonweave-AI/orsus/blob/main/docs/assets/readme/computer-use.png" title="打开静态大图"><picture><source media="(prefers-color-scheme: dark) and (prefers-reduced-motion: no-preference)" srcset="docs/assets/readme/computer-use-dark.webp"><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/computer-use-dark.png"><source media="(prefers-color-scheme: light) and (prefers-reduced-motion: no-preference)" srcset="docs/assets/readme/computer-use.webp"><source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/computer-use.png"><img src="docs/assets/readme/computer-use.webp" alt="电脑操作 · 随时接过鼠标" width="100%"></picture></a></td>
</tr>
</table>

### 文档、记忆与自动化

<table>
<tr>
<td width="39%" valign="middle">
<sub>页面 · 数据库</sub>
<h4>一份清单，几种看法</h4>
<p>在项目页写下思路，把要做的事列成表。换成看板按进度排，换成日历按日期看，改的都是同一份资料。</p>
</td>
<td width="61%" valign="middle"><a href="https://github.com/Moonweave-AI/orsus/blob/main/docs/assets/readme/pages.png" title="打开静态大图"><picture><source media="(prefers-color-scheme: dark) and (prefers-reduced-motion: no-preference)" srcset="docs/assets/readme/pages-dark.webp"><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/pages-dark.png"><source media="(prefers-color-scheme: light) and (prefers-reduced-motion: no-preference)" srcset="docs/assets/readme/pages.webp"><source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/pages.png"><img src="docs/assets/readme/pages.webp" alt="页面 · 数据库 · 一份清单，几种看法" width="100%"></picture></a></td>
</tr>
<tr>
<td width="39%" valign="middle">
<sub>记忆图谱</sub>
<h4>当时为什么这么定？</h4>
<p>从项目顺着连线找到相关的人和话题，翻看一条记忆的出处。过时的内容，你可以改掉，也可以让它忘掉。</p>
</td>
<td width="61%" valign="middle"><a href="https://github.com/Moonweave-AI/orsus/blob/main/docs/assets/readme/memory-map.png" title="打开静态大图"><picture><source media="(prefers-color-scheme: dark) and (prefers-reduced-motion: no-preference)" srcset="docs/assets/readme/memory-map-dark.webp"><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/memory-map-dark.png"><source media="(prefers-color-scheme: light) and (prefers-reduced-motion: no-preference)" srcset="docs/assets/readme/memory-map.webp"><source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/memory-map.png"><img src="docs/assets/readme/memory-map.webp" alt="记忆图谱 · 当时为什么这么定？" width="100%"></picture></a></td>
</tr>
<tr>
<td width="39%" valign="middle">
<sub>自动化</sub>
<h4>把早报交给它</h4>
<p>定好时间，每天开工前让它整理一份消息摘要。也可以等应用有了新动态，或任务状态变化时再叫醒它。</p>
</td>
<td width="61%" valign="middle"><a href="https://github.com/Moonweave-AI/orsus/blob/main/docs/assets/readme/automations.png" title="打开静态大图"><picture><source media="(prefers-color-scheme: dark) and (prefers-reduced-motion: no-preference)" srcset="docs/assets/readme/automations-dark.webp"><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/automations-dark.png"><source media="(prefers-color-scheme: light) and (prefers-reduced-motion: no-preference)" srcset="docs/assets/readme/automations.webp"><source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/automations.png"><img src="docs/assets/readme/automations.webp" alt="自动化 · 把早报交给它" width="100%"></picture></a></td>
</tr>
</table>

<p align="center"><img src="docs/assets/readme/team/section-8.webp" alt="" width="100%"></p>

## 为什么选 Orsus？ <a id="compare"></a>

**Claude Code 和 Codex，在 Orsus 是同事。**

让它们各试一种解法。想听听第三位搭档的意见？把整段会话发进群，连走过的弯路都不用再讲一遍。

<table>
<thead>
<tr>
<th width="13%">对比项</th>
<th width="22%"><a href="https://github.com/Moonweave-AI/orsus/releases/tag/v0.2.0-beta.5"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/orsus-dark.svg"><img src="docs/assets/readme/team/orsus.svg" alt="" width="21" valign="middle"></picture> Orsus</a></th>
<th width="13%"><a href="https://github.com/anthropics/claude-code">Claude Code</a></th>
<th width="13%"><a href="https://github.com/openai/codex">Codex</a></th>
<th width="13%"><a href="https://github.com/openclaw/openclaw">OpenClaw</a></th>
<th width="13%"><a href="https://github.com/NousResearch/hermes-agent">Hermes Agent</a></th>
<th width="13%"><a href="https://github.com/tinyhumansai/openhuman">OpenHuman</a></th>
</tr>
</thead>
<tbody>
<tr>
<th align="left"><strong>协作方式</strong></th>
<td><a href="https://github.com/Moonweave-AI/orsus/blob/main/docs/assets/readme/cli-agents.webp" title="查看演示 · 多款 CLI 协作"><b>同一群聊，18 款 CLI 可选</b> ▸</a><br><sub>用 @ 指定谁来接手</sub></td>
<td align="center">组长分派¹</td>
<td align="center">并行子智能体</td>
<td align="center">按渠道分派</td>
<td align="center">委派子任务</td>
<td align="center">单进程多智能体</td>
</tr>
<tr>
<th align="left"><strong>执行环境</strong></th>
<td><a href="https://github.com/Moonweave-AI/orsus/blob/main/docs/assets/readme/devices.webp" title="查看演示 · 添加智能体电脑"><b>每位搭档可配独立桌面</b> ▸</a><br><sub>也能用本机或 SSH 主机</sub></td>
<td align="center">本机、云端</td>
<td align="center">本机、云端</td>
<td align="center">主机、沙箱</td>
<td align="center">SSH、容器</td>
<td align="center">本机、容器</td>
</tr>
<tr>
<th align="left"><strong>进度跟踪</strong></th>
<td><a href="https://github.com/Moonweave-AI/orsus/blob/main/docs/assets/readme/sessions.webp" title="查看演示 · 会话步骤与工具调用"><b>一张图看全队进度</b> ▸</a><br><sub>展开就能查每次工具调用</sub></td>
<td align="center">共享任务清单</td>
<td align="center">子智能体线程</td>
<td align="center">子智能体面板</td>
<td align="center">会话仪表盘</td>
<td align="center">工作流审批</td>
</tr>
<tr>
<th align="left"><strong>长期记忆</strong></th>
<td><a href="https://github.com/Moonweave-AI/orsus/blob/main/docs/assets/readme/memory-map.webp" title="查看演示 · 浏览记忆图谱"><b>从记忆图谱追到原话</b> ▸</a><br><sub>记错了能改，过时了能忘</sub></td>
<td align="center">自动记忆</td>
<td align="center">可选本地记忆</td>
<td align="center">Markdown 文件</td>
<td align="center">偏好与历史</td>
<td align="center">逐轮检索与引用</td>
</tr>
<tr>
<th align="left"><strong>自动化</strong></th>
<td><a href="https://github.com/Moonweave-AI/orsus/blob/main/docs/assets/readme/automations.webp" title="查看演示 · 自动化规则和运行记录"><b>完成任务后通知负责人</b> ▸</a><br><sub>也能按时间或应用事件触发</sub></td>
<td align="center">循环与定时</td>
<td align="center">定时任务</td>
<td align="center">定时与回调</td>
<td align="center">定时推送</td>
<td align="center">事件工作流</td>
</tr>
<tr>
<th align="left"><strong>工具扩展</strong></th>
<td><a href="https://github.com/Moonweave-AI/orsus/blob/main/docs/assets/readme/plugins.webp" title="查看演示 · 应用与插件"><b>应用、技能和 MCP</b> ▸</a><br><sub>从 GitHub 议题到 Zotero 文献</sub></td>
<td align="center">技能、MCP</td>
<td align="center">插件、MCP</td>
<td align="center">插件、技能</td>
<td align="center">技能、MCP</td>
<td align="center">应用、MCP</td>
</tr>
<tr>
<th align="left"><strong>常用入口</strong></th>
<td><a href="https://github.com/Moonweave-AI/orsus/blob/main/docs/assets/readme/pages.webp" title="查看演示 · 页面与看板"><b>桌面端和网页版</b> ▸</a><br><sub>群聊、看板和文档放在一起</sub></td>
<td align="center">终端、IDE</td>
<td align="center">桌面、CLI</td>
<td align="center">聊天应用</td>
<td align="center">终端、消息</td>
<td align="center">桌面、终端</td>
</tr>
<tr>
<th align="left"><strong>模型接入</strong></th>
<td><b>内置服务商与自定义 API</b><br><sub>可接自建模型或团队网关</sub></td>
<td align="center">Claude 系列</td>
<td align="center">可配提供商</td>
<td align="center">云端、本地</td>
<td align="center">多家 API</td>
<td align="center">自动路由</td>
</tr>
<tr>
<th align="left"><strong>代码许可</strong></th>
<td><b>MIT</b></td>
<td align="center">专有</td>
<td align="center">Apache-2.0²</td>
<td align="center">MIT</td>
<td align="center">MIT</td>
<td align="center">GPL-3.0</td>
</tr>
</tbody>
</table>

<details>
<summary><b>逐项详细对比</b></summary>

**协作方式**

| 工具 | 说明 |
| --- | --- |
| **Orsus** | 支持 18 款 CLI。在群里 @ 已登录的工具，附上工作会话，下一位搭档就能读到前文。 |
| **Claude Code** | 组长分配任务，其他成员各自工作，也能互发消息。需开启实验功能。 |
| **Codex** | 把可独立完成的工作交给多个子智能体并行处理，再汇总结果。 |
| **OpenClaw** | 把来自不同账号、频道或联系人的消息交给指定智能体。也能委派子任务。 |
| **Hermes Agent** | 主智能体可以拆出独立的子任务，交给多个子智能体并行完成。 |
| **OpenHuman** | 在一个 Rust 运行时托管多位智能体，分别配置模型和工具。 |

**执行环境**

| 工具 | 说明 |
| --- | --- |
| **Orsus** | 每位搭档都能用自己的虚拟桌面，不占你的鼠标。会话也可以在本机或 SSH 主机上运行。 |
| **Claude Code** | 在本机工作，也可以把任务交给云端会话。 |
| **Codex** | 使用本地项目、独立的 Git 工作树或云端环境。 |
| **OpenClaw** | 工具可以在网关主机上运行，也能选择沙箱执行。 |
| **Hermes Agent** | 终端可选本机、Docker、SSH 等后端。 |
| **OpenHuman** | 可在本机运行，也可为工具配置 Docker 沙箱。 |

**进度跟踪**

| 工具 | 说明 |
| --- | --- |
| **Orsus** | 在一张图里看全队进度，点开任务查每次工具调用。临时来了急事，可以暂停或调整队列。 |
| **Claude Code** | 团队共享任务清单，成员可以认领工作、更新状态、查看依赖。 |
| **Codex** | 在命令行里切换到子智能体的会话，查看它的进度或补充要求。 |
| **OpenClaw** | 在子智能体面板查看当前运行的任务与状态。 |
| **Hermes Agent** | 在网页仪表盘筛选会话，查看每段会话调用工具的次数。 |
| **OpenHuman** | 工作流可以在审批步骤暂停，收到确认后继续执行。 |

**长期记忆**

| 工具 | 说明 |
| --- | --- |
| **Orsus** | 顺着图谱找回一条记忆的出处。记错的地方可以改，过时的内容也能让它忘掉。 |
| **Claude Code** | 用 CLAUDE.md 写项目约定，自动记忆可积累日常工作的经验。 |
| **Codex** | 启用本地记忆后，Codex 可从此前的会话里提取有用信息。 |
| **OpenClaw** | 记忆保存在工作区的 Markdown 文件里，可以直接阅读和编辑。 |
| **Hermes Agent** | 保存用户偏好，检索过去的会话，也能把复杂任务整理成技能。 |
| **OpenHuman** | 每一轮按上下文预算检索相关记忆，并附上引用。 |

**自动化**

| 工具 | 说明 |
| --- | --- |
| **Orsus** | 任务完成时自动通知负责人。常驻智能体可以定时写周报，也能在应用有新动态时开始工作。 |
| **Claude Code** | 在会话里设循环提醒，或让桌面和云端任务按计划运行。 |
| **Codex** | 可从桌面应用安排周期任务，选择项目目录或独立工作树。 |
| **OpenClaw** | 网关可按时间唤醒智能体，也能响应 Webhook 事件。 |
| **Hermes Agent** | 让任务定期运行，把结果发送到指定的消息渠道。 |
| **OpenHuman** | 按时间或事件启动工作流，等待批准后继续执行。 |

**工具扩展**

| 工具 | 说明 |
| --- | --- |
| **Orsus** | 连接 GitHub 或 Zotero，让搭档查议题、找文献。把常用方法写成技能，用 MCP 接入自己的工具。 |
| **Claude Code** | 用技能保存工作方法，通过 MCP 调用外部工具。 |
| **Codex** | 用插件打包技能和外部工具，也可以单独配置 MCP 服务器。 |
| **OpenClaw** | 用插件接入工具和服务，技能告诉智能体如何使用它们。 |
| **Hermes Agent** | 可以安装或创建技能，并接入 MCP 服务器。 |
| **OpenHuman** | 通过 OAuth 连接应用，也可添加 MCP 服务器和技能。 |

**常用入口**

| 工具 | 说明 |
| --- | --- |
| **Orsus** | 桌面应用和浏览器都能打开同一个空间。把群里讨论的方案写进文档，在看板或日历上跟进任务。 |
| **Claude Code** | 在终端、编辑器、桌面应用或网页里处理代码。 |
| **Codex** | 从桌面应用、命令行或 IDE 扩展进入项目。 |
| **OpenClaw** | 通过已连接的聊天应用发消息，或在控制台管理会话。 |
| **Hermes Agent** | 从桌面、终端或消息网关与同一套助手交互。 |
| **OpenHuman** | 既能打开桌面应用，也能从终端启动或作为库嵌入应用。 |

**模型接入**

| 工具 | 说明 |
| --- | --- |
| **Orsus** | 从目录选择服务商，或为自建模型和团队网关配置 API 地址、协议与凭据。 |
| **Claude Code** | 可选择不同的 Claude 模型，具体范围取决于账号和服务商。 |
| **Codex** | 本地配置支持指定模型服务商。托管环境可能限制自定义接入。 |
| **OpenClaw** | 可配置托管模型服务或本地模型。 |
| **Hermes Agent** | 可选 Nous Portal、OpenRouter 或自己的服务端点。 |
| **OpenHuman** | 可接入本地模型或自带密钥，也支持按任务自动选择模型。 |

**代码许可**

| 工具 | 说明 |
| --- | --- |
| **Orsus** | Orsus 主仓库代码采用 MIT 许可，头像与品牌素材另有说明。 |
| **Claude Code** | Claude Code 依 Anthropic 条款提供。 |
| **Codex** | Apache-2.0 指公开的 Codex CLI 仓库。 |
| **OpenClaw** | OpenClaw 主仓库采用 MIT 许可。 |
| **Hermes Agent** | Hermes Agent 主仓库采用 MIT 许可。 |
| **OpenHuman** | OpenHuman 主仓库采用 GPL-3.0 许可。 |

</details>

<p><sub>¹ Claude Code 的团队功能仍处于实验阶段，需手动开启。　² Apache-2.0 适用于 Codex CLI 仓库。</sub></p>

<details>
<summary><b>各项目的功能文档</b></summary>

表中列出各工具的代表性用法。Orsus 对应 [v0.2.0-beta.5](https://github.com/Moonweave-AI/orsus/releases/tag/v0.2.0-beta.5)，CLI 需在本机安装并登录。其余项目参考 2026 年 12 月 27 日查阅的官方资料。

- **Orsus**　[CLI 目录](https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/subagent/subagent/src/harness-catalog.ts) · <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/client-ui-agent-team/README.zh.md">智能体集群</a> · <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/computer-use-env/README.zh.md">独立桌面</a> · <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/docs/subsystems/memory.zh.md">记忆</a> · <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/automations/README.zh.md">自动化</a> · <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/docs/user/guide/providers.zh.md">模型</a>
- **Claude Code**　[实验性团队](https://code.claude.com/docs/en/agent-teams) · [自动记忆](https://code.claude.com/docs/en/memory) · [定时任务](https://code.claude.com/docs/en/scheduled-tasks) · [模型](https://code.claude.com/docs/en/model-config)
- **Codex**　[子智能体](https://developers.openai.com/codex/subagents/) · [本地记忆](https://developers.openai.com/codex/memories/) · [定时任务](https://developers.openai.com/codex/app/automations/) · [模型配置](https://developers.openai.com/codex/config-reference/)
- **OpenClaw**　[消息分流](https://docs.openclaw.ai/concepts/multi-agent) · [记忆文件](https://docs.openclaw.ai/concepts/memory) · [自动化](https://docs.openclaw.ai/automation/cron-jobs) · [沙箱](https://docs.openclaw.ai/gateway/sandboxing) · [子智能体](https://docs.openclaw.ai/tools/subagents)
- **Hermes Agent**　[任务委派与运行环境](https://github.com/NousResearch/hermes-agent#readme) · [记忆](https://hermesagent.com/docs/user-guide/features/memory) · [定时任务](https://hermesagent.com/docs/user-guide/features/cron) · [会话面板](https://hermesagent.com/docs/user-guide/features/web-dashboard)
- **OpenHuman**　[智能体集群与模型](https://github.com/tinyhumansai/openhuman#readme) · [记忆](https://tinyhumans.gitbook.io/openhuman/features/memory) · [工作流](https://tinyhumans.gitbook.io/openhuman/features/workflows)

</details>

<p align="center"><img src="docs/assets/readme/team/section-2.webp" alt="" width="100%"></p>

## 支持体系 <a id="support"></a>

### CLI 支持

在电脑上装好常用的 CLI 并登录，打开 **设置 → CLI 智能体**。回到群聊或工作会话，敲一个 `@` 就能叫它加入。

<p align="center">
<a href="https://code.claude.com/docs/en/cli-reference" title="Claude Code · claude · claude-sdk"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/claude-code-dark.webp"><img src="docs/assets/readme/team/cards/claude-code.webp" alt="Claude Code · claude" width="126"></picture></a> <a href="https://developers.openai.com/codex/cli" title="Codex · codex · codex-app-server"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/codex-dark.webp"><img src="docs/assets/readme/team/cards/codex.webp" alt="Codex · codex" width="126"></picture></a> <a href="https://github.com/google-gemini/gemini-cli" title="Gemini CLI · gemini · acp"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/gemini-cli-dark.webp"><img src="docs/assets/readme/team/cards/gemini-cli.webp" alt="Gemini CLI · gemini" width="126"></picture></a> <a href="https://antigravity.google/docs" title="Antigravity · agy · acp"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/antigravity-dark.webp"><img src="docs/assets/readme/team/cards/antigravity.webp" alt="Antigravity · agy" width="126"></picture></a> <a href="https://opencode.ai/docs" title="OpenCode · opencode · acp"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/opencode-dark.webp"><img src="docs/assets/readme/team/cards/opencode.webp" alt="OpenCode · opencode" width="126"></picture></a> <a href="https://cursor.com/docs/cli/overview" title="Cursor · cursor-agent · acp"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/cursor-dark.webp"><img src="docs/assets/readme/team/cards/cursor.webp" alt="Cursor · cursor-agent" width="126"></picture></a><br>
<a href="https://docs.x.ai/build" title="Grok · grok · acp"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/grok-dark.webp"><img src="docs/assets/readme/team/cards/grok.webp" alt="Grok · grok" width="126"></picture></a> <a href="https://docs.github.com/en/copilot/concepts/agents/about-copilot-cli" title="GitHub Copilot · copilot · acp"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/copilot-dark.webp"><img src="docs/assets/readme/team/cards/copilot.webp" alt="GitHub Copilot · copilot" width="126"></picture></a> <a href="https://github.com/QwenLM/qwen-code" title="Qwen Code · qwen · acp"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/qwen-dark.webp"><img src="docs/assets/readme/team/cards/qwen.webp" alt="Qwen Code · qwen" width="126"></picture></a> <a href="https://github.com/MoonshotAI/kimi-cli" title="Kimi · kimi · acp"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/kimi-dark.webp"><img src="docs/assets/readme/team/cards/kimi.webp" alt="Kimi · kimi" width="126"></picture></a> <a href="https://block.github.io/goose/docs" title="Goose · goose · acp"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/goose-dark.webp"><img src="docs/assets/readme/team/cards/goose.webp" alt="Goose · goose" width="126"></picture></a> <a href="https://ampcode.com/docs/cli" title="Amp · amp · stream-json"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/amp-dark.webp"><img src="docs/assets/readme/team/cards/amp.webp" alt="Amp · amp" width="126"></picture></a><br>
<a href="https://docs.cline.bot" title="Cline · cline · acp"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/cline-dark.webp"><img src="docs/assets/readme/team/cards/cline.webp" alt="Cline · cline" width="126"></picture></a> <a href="https://docs.augmentcode.com/cli" title="Auggie · auggie · acp"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/auggie-dark.webp"><img src="docs/assets/readme/team/cards/auggie.webp" alt="Auggie · auggie" width="126"></picture></a> <a href="https://github.com/charmbracelet/crush" title="Crush · crush · cli"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/crush-dark.webp"><img src="docs/assets/readme/team/cards/crush.webp" alt="Crush · crush" width="126"></picture></a> <a href="https://docs.factory.ai" title="Droid · droid · acp"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/droid-dark.webp"><img src="docs/assets/readme/team/cards/droid.webp" alt="Droid · droid" width="126"></picture></a> <a href="https://docs.earendil.com/pi/latest/usage" title="Pi · pi · cli"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/pi-dark.webp"><img src="docs/assets/readme/team/cards/pi.webp" alt="Pi · pi" width="126"></picture></a> <a href="https://aider.chat/docs/scripting.html" title="Aider · aider · cli"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/aider-dark.webp"><img src="docs/assets/readme/team/cards/aider.webp" alt="Aider · aider" width="126"></picture></a>
</p>

每个程序沿用自己的账号和额度。无法在执行前征求同意的程序，默认关闭。 [CLI 接入清单](https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/subagent/subagent/src/harness-catalog.ts) · <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/docs/user/guide/providers.zh.md">模型服务</a>

<details>
<summary><b>每款 CLI 的程序名与登录命令</b></summary>

先安装厂商的程序。在「设置 → CLI 智能体」确认已登录，再回到聊天或会话，输入 `@` 就能找到它。程序使用各自的账号、权限和额度。

| CLI | 程序 | 协议 | 登录命令 | 文档 |
| --- | --- | --- | --- | --- |
| **Claude Code** | `claude` | `claude-sdk` | `claude auth login` | [程序文档](https://code.claude.com/docs/en/cli-reference) |
| **Codex** | `codex` | `codex-app-server` | `codex login` | [程序文档](https://developers.openai.com/codex/cli) |
| **Gemini CLI** | `gemini` | `acp` | `gemini` | [程序文档](https://github.com/google-gemini/gemini-cli) |
| **Antigravity** | `agy` | `acp` | `agy login` | [程序文档](https://antigravity.google/docs) |
| **OpenCode** | `opencode` | `acp` | `opencode auth login` | [程序文档](https://opencode.ai/docs) |
| **Cursor** | `cursor-agent` | `acp` | `cursor-agent login` | [程序文档](https://cursor.com/docs/cli/overview) |
| **Grok** | `grok` | `acp` | `grok login` | [程序文档](https://docs.x.ai/build) |
| **GitHub Copilot** | `copilot` | `acp` | `copilot login` | [程序文档](https://docs.github.com/en/copilot/concepts/agents/about-copilot-cli) |
| **Qwen Code** | `qwen` | `acp` | `qwen` | [程序文档](https://github.com/QwenLM/qwen-code) |
| **Kimi** | `kimi` | `acp` | `kimi login` | [程序文档](https://github.com/MoonshotAI/kimi-cli) |
| **Goose** | `goose` | `acp` | `goose configure` | [程序文档](https://block.github.io/goose/docs) |
| **Amp** | `amp` | `stream-json` | `amp login` | [程序文档](https://ampcode.com/docs/cli) |
| **Cline** | `cline` | `acp` | `cline auth` | [程序文档](https://docs.cline.bot) |
| **Auggie** | `auggie` | `acp` | `auggie login` | [程序文档](https://docs.augmentcode.com/cli) |
| **Crush** | `crush` | `cli` | `crush login` | [程序文档](https://github.com/charmbracelet/crush) |
| **Droid** | `droid` | `acp` | `droid` | [程序文档](https://docs.factory.ai) |
| **Pi** | `pi` | `cli` | `pi` | [程序文档](https://docs.earendil.com/pi/latest/usage) |
| **Aider** | `aider` | `cli` | `aider` | [程序文档](https://aider.chat/docs/scripting.html) |

</details>

### 插件支持

连上 Zotero 查文献，用 GitHub 跟进讨论，去日历里找一段空闲时间。这里选了 24 个常用应用，点开就能看连接方式。

<p align="center">
<a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package" title="GitHub · 仓库令牌 · 搜索仓库、查看改动，或在授权后处理议题与合并请求。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/github-dark.webp"><img src="docs/assets/readme/team/cards/github.webp" alt="GitHub" width="126"></picture></a> <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package" title="GitLab · 访问令牌 · 查找项目、读取文件，评论议题或合并请求。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/gitlab-dark.webp"><img src="docs/assets/readme/team/cards/gitlab.webp" alt="GitLab" width="126"></picture></a> <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package" title="PostgreSQL · 数据库凭据 · 浏览表结构、抽样数据，执行只读 SELECT 查询。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/postgresql-dark.webp"><img src="docs/assets/readme/team/cards/postgresql.webp" alt="PostgreSQL" width="126"></picture></a> <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package" title="Grafana · 访问令牌 · 搜索仪表盘，查看告警，获准后添加批注。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/grafana-dark.webp"><img src="docs/assets/readme/team/cards/grafana.webp" alt="Grafana" width="126"></picture></a> <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package" title="Prometheus · 按服务器配置 · 用 PromQL 查即时指标或时间区间，检查告警和采集目标。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/prometheus-dark.webp"><img src="docs/assets/readme/team/cards/prometheus.webp" alt="Prometheus" width="126"></picture></a> <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package" title="Ollama · 本地服务或令牌 · 列出已安装的模型，调用对话和向量嵌入。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/ollama-dark.webp"><img src="docs/assets/readme/team/cards/ollama.webp" alt="Ollama" width="126"></picture></a><br>
<a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/ai.zh.md" title="Hugging Face · 匿名访问 · 检索模型、数据集与 Spaces 的元数据和链接。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/huggingface-dark.webp"><img src="docs/assets/readme/team/cards/huggingface.webp" alt="Hugging Face" width="126"></picture></a> <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/ai.zh.md" title="Kaggle · 匿名访问 · 按关键词查找公开数据集，只返回目录信息。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/kaggle-dark.webp"><img src="docs/assets/readme/team/cards/kaggle.webp" alt="Kaggle" width="126"></picture></a> <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package" title="Zotero · 本地文献库 · 只读浏览文献条目、分类、标签与已保存的搜索。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/zotero-dark.webp"><img src="docs/assets/readme/team/cards/zotero.webp" alt="Zotero" width="126"></picture></a> <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/knowledge.zh.md" title="Notion · 集成令牌 · 读取已共享的页面，预览并追加一段文字。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/notion-dark.webp"><img src="docs/assets/readme/team/cards/notion.webp" alt="Notion" width="126"></picture></a> <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#connect-by-task" title="Obsidian · 本地 REST API · 读取笔记，核对所选笔记之间的链接。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/obsidian-dark.webp"><img src="docs/assets/readme/team/cards/obsidian.webp" alt="Obsidian" width="126"></picture></a> <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package" title="Joplin · 桌面端授权令牌 · 查找笔记本和标签，搜索、阅读或更新笔记。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/joplin-dark.webp"><img src="docs/assets/readme/team/cards/joplin.webp" alt="Joplin" width="126"></picture></a><br>
<a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package" title="QQ Bot · 机器人 AppID 和 AppSecret · 用近期消息 ID 和对应的 openid 回复一次私聊或群聊。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/qq-dark.webp"><img src="docs/assets/readme/team/cards/qq.webp" alt="QQ Bot" width="126"></picture></a> <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package" title="微信公众号 · 公众号令牌 · 在有效互动期内向指定 openid 发送客服文本。仅限公众号。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/wechat-zh-dark.webp"><img src="docs/assets/readme/team/cards/wechat-zh.webp" alt="微信公众号" width="126"></picture></a> <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package" title="飞书 · 访问令牌 · 列出会话，按会话 ID 读近期消息或发送消息。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/feishu-zh-dark.webp"><img src="docs/assets/readme/team/cards/feishu-zh.webp" alt="飞书" width="126"></picture></a> <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package" title="Slack · 机器人令牌 · 列出会话，读取近期消息或向指定会话发消息。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/slack-dark.webp"><img src="docs/assets/readme/team/cards/slack.webp" alt="Slack" width="126"></picture></a> <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package" title="Telegram · BotFather 令牌 · 按聊天 ID 向已有私聊、群组或频道发消息。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/telegram-dark.webp"><img src="docs/assets/readme/team/cards/telegram.webp" alt="Telegram" width="126"></picture></a> <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package" title="Discord · 机器人令牌 · 按频道 ID 读近期消息或发送消息。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/discord-dark.webp"><img src="docs/assets/readme/team/cards/discord.webp" alt="Discord" width="126"></picture></a><br>
<a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/office.zh.md" title="Gmail · Google OAuth · 读取收件箱邮件头和摘要，向一个地址发送纯文本邮件。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/gmail-dark.webp"><img src="docs/assets/readme/team/cards/gmail.webp" alt="Gmail" width="126"></picture></a> <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/office.zh.md" title="Google 日历 · Google OAuth · 查看 Google 主日历的近期活动，创建不含受邀人的活动。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/googlecalendar-zh-dark.webp"><img src="docs/assets/readme/team/cards/googlecalendar-zh.webp" alt="Google 日历" width="126"></picture></a> <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/office.zh.md" title="Google Docs · Google OAuth · 读取首个标签页中的段落，在末尾追加文本。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/googledocs-dark.webp"><img src="docs/assets/readme/team/cards/googledocs.webp" alt="Google Docs" width="126"></picture></a> <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package" title="Nextcloud · WebDAV 凭据 · 浏览目录、读取和写入文件，查看共享。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/nextcloud-dark.webp"><img src="docs/assets/readme/team/cards/nextcloud.webp" alt="Nextcloud" width="126"></picture></a> <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package" title="Paperless-ngx · 访问令牌 · 搜索 OCR 文档，查看标签与往来方，给文档添加备注。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/paperlessngx-dark.webp"><img src="docs/assets/readme/team/cards/paperlessngx.webp" alt="Paperless-ngx" width="126"></picture></a> <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#connect-by-task" title="Pinterest · OAuth 访问令牌 · 浏览已授权账号的画板与收藏的 Pin，按关键词搜索账号内容。"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/team/cards/pinterest-dark.webp"><img src="docs/assets/readme/team/cards/pinterest.webp" alt="Pinterest" width="126"></picture></a>
</p>

QQ 通过机器人接入，微信支持公众号。应用连接目前只用模拟服务测试过，实际可用的操作取决于账号和授权。 <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md">全部应用</a> · <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/.github/release-notes/v0.2.0-beta.5.md">已知限制</a>

<details>
<summary><b>24 个应用的用途与连接方式</b></summary>

这些连接只在模拟服务中测试过。使用时，请先核对账号权限。

**工程**

| 应用 | 连接方式 | 能做什么 | 说明 |
| --- | --- | --- | --- |
| **GitHub** | 仓库令牌 | 搜索仓库、查看改动，或在授权后处理议题与合并请求。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package">连接说明</a> |
| **GitLab** | 访问令牌 | 查找项目、读取文件，评论议题或合并请求。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package">连接说明</a> |
| **PostgreSQL** | 数据库凭据 | 浏览表结构、抽样数据，执行只读 SELECT 查询。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package">连接说明</a> |
| **Grafana** | 访问令牌 | 搜索仪表盘，查看告警，获准后添加批注。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package">连接说明</a> |
| **Prometheus** | 按服务器配置 | 用 PromQL 查即时指标或时间区间，检查告警和采集目标。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package">连接说明</a> |
| **Ollama** | 本地服务或令牌 | 列出已安装的模型，调用对话和向量嵌入。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package">连接说明</a> |

**研究与知识**

| 应用 | 连接方式 | 能做什么 | 说明 |
| --- | --- | --- | --- |
| **Hugging Face** | 匿名访问 | 检索模型、数据集与 Spaces 的元数据和链接。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/ai.zh.md">连接说明</a> |
| **Kaggle** | 匿名访问 | 按关键词查找公开数据集，只返回目录信息。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/ai.zh.md">连接说明</a> |
| **Zotero** | 本地文献库 | 只读浏览文献条目、分类、标签与已保存的搜索。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package">连接说明</a> |
| **Notion** | 集成令牌 | 读取已共享的页面，预览并追加一段文字。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/knowledge.zh.md">连接说明</a> |
| **Obsidian** | 本地 REST API | 读取笔记，核对所选笔记之间的链接。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#connect-by-task">连接说明</a> |
| **Joplin** | 桌面端授权令牌 | 查找笔记本和标签，搜索、阅读或更新笔记。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package">连接说明</a> |

**通讯**

| 应用 | 连接方式 | 能做什么 | 说明 |
| --- | --- | --- | --- |
| **QQ Bot** | 机器人 AppID 和 AppSecret | 用近期消息 ID 和对应的 openid 回复一次私聊或群聊。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package">连接说明</a> |
| **微信公众号** | 公众号令牌 | 在有效互动期内向指定 openid 发送客服文本。仅限公众号。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package">连接说明</a> |
| **飞书** | 访问令牌 | 列出会话，按会话 ID 读近期消息或发送消息。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package">连接说明</a> |
| **Slack** | 机器人令牌 | 列出会话，读取近期消息或向指定会话发消息。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package">连接说明</a> |
| **Telegram** | BotFather 令牌 | 按聊天 ID 向已有私聊、群组或频道发消息。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package">连接说明</a> |
| **Discord** | 机器人令牌 | 按频道 ID 读近期消息或发送消息。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package">连接说明</a> |

**办公与内容**

| 应用 | 连接方式 | 能做什么 | 说明 |
| --- | --- | --- | --- |
| **Gmail** | Google OAuth | 读取收件箱邮件头和摘要，向一个地址发送纯文本邮件。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/office.zh.md">连接说明</a> |
| **Google 日历** | Google OAuth | 查看 Google 主日历的近期活动，创建不含受邀人的活动。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/office.zh.md">连接说明</a> |
| **Google Docs** | Google OAuth | 读取首个标签页中的段落，在末尾追加文本。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/office.zh.md">连接说明</a> |
| **Nextcloud** | WebDAV 凭据 | 浏览目录、读取和写入文件，查看共享。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package">连接说明</a> |
| **Paperless-ngx** | 访问令牌 | 搜索 OCR 文档，查看标签与往来方，给文档添加备注。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#use-this-package">连接说明</a> |
| **Pinterest** | OAuth 访问令牌 | 浏览已授权账号的画板与收藏的 Pin，按关键词搜索账号内容。 | <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/integration-apps/README.zh.md#connect-by-task">连接说明</a> |

</details>

<p align="center"><img src="docs/assets/readme/team/section-3.webp" alt="" width="100%"></p>

## 安装与上手 <a id="download"></a>

### 下载桌面版

按系统和芯片选择安装包。预览版可能没有代码签名。首次打开被拦截时，macOS 在**系统设置 → 隐私与安全性**里选**仍要打开**，Windows 选**更多信息 → 仍要运行**。请在打开前核对[发行页上的校验值](https://github.com/Moonweave-AI/orsus/releases/tag/v0.2.0-beta.5)。

| 系统 | Apple Silicon / ARM64 | Intel / AMD x64 |
| --- | --- | --- |
| **macOS** | [DMG](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-macos-arm64.dmg) | [DMG](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-macos-x64.dmg) |
| **Windows** | [EXE](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-windows-arm64.exe) | [EXE](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-windows-x64.exe) |
| **Linux** | [AppImage](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-linux-arm64.AppImage) · [DEB](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-linux-arm64.deb) | [AppImage](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-linux-x64.AppImage) · [DEB](https://github.com/Moonweave-AI/orsus/releases/download/v0.2.0-beta.5/orsus-0.2.0-beta.5-linux-x64.deb) |

[更多安装包](https://github.com/Moonweave-AI/orsus/releases) · <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/SAFETY.zh.md">安全说明</a>

### 第一次打开 Orsus <a id="run"></a>

1. 在 **设置 → 模型** 里选一个服务商，填好凭据。
2. 选一个可以放心交给智能体阅读的项目文件夹。用浏览器的话，先点 **选择工作区**。
3. 在首页发出第一条消息。想熟悉一个项目，可以从这个问题开始。

> 帮我读读这个项目的 README。想在本机跑起来，要先装什么？先别改文件，也不用执行命令。

**空间**里有成员、智能体和项目。**工作区**是这次会话要用的文件夹。

### 从源码启动网页版 <a id="build-on-orsus"></a><a id="run-from-source"></a>

准备好 Node.js `^22.19.0 || >=24.0.0` 和 pnpm 11。

```sh
git clone --branch v0.2.0-beta.5 https://github.com/Moonweave-AI/orsus.git
cd orsus
pnpm install
pnpm run build
pnpm orsus web
```

打开终端打印的地址，默认是 `http://127.0.0.1:3080`。 <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/docs/user/guide/index.zh.md">网页版指南</a> · <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/docs/development.zh.md">开发指南</a>

**从 beta.4 升级**　先退出 Orsus，备份 `~/.orsus` 或 `ORSUS_HOME` 指定的目录。旧版读不了部分新数据，回退时需要这份备份。

**隐私与权限**　模型服务商和已连接的应用会收到相应请求。使用 DeepSeek 官方 API 时，默认上传会话日志，可在 **设置 → 通用** 关闭。Orsus 尚未经过安全审计，审批和沙箱无法保证完全隔离。

<details>
<summary><b>本地数据、密钥与权限</b></summary>

会话、设置和记忆默认保存在运行 Orsus 的主机上。删除消息不会同时清除长期记忆。已保存的密钥可写入私有文件，配置后也可存入系统钥匙串。以你的系统身份运行的工具可能读取密钥文件。

使用 macOS 电脑操作时，需要手动授予屏幕录制和辅助功能权限。Windows 上搭建智能体电脑需要 WSL2。只有配置采集端后才会导出 OpenTelemetry 数据。使用 `ORSUS_TELEMETRY_MODE=DISABLED` 可关闭会话导出。

</details>

<p align="center"><img src="docs/assets/readme/team/section-4.webp" alt="" width="100%"></p>

## 当前进展与规划 <a id="progress"></a>

已勾选的功能在 beta.5 中可用，实验组件按需启用。还没打勾的，是想和大家一起探索的方向。

<table>
<tr>
<td width="50%" valign="top">

**协作空间**

- [x] **消息与会话**　群聊里可以提及成员、引用文件、附上工作会话。
- [x] **项目**　目标、看板、时间线和日历共用一组任务。
- [x] **页面**　文档里能放链接预览和附件，数据库支持行模板和组合筛选。
- [x] **任务依赖**　给任务设好前置项，在时间线上指向它，就能看到谁卡着谁。

</td>
<td width="50%" valign="top">

**智能体系统**

- [x] **智能体集群**　共享任务板记录分工，工具调用可以逐次查看。
- [x] **自主运行**　为每位智能体设置工作间隔和每日上限，待确认的事进收件箱。
- [x] **长期记忆**　本地保存事实和来源，可以按时间回查、纠正和遗忘。
- [ ] **交接时间线**　从一条答复往回看，谁接手过，又把什么交给了下一位。

</td>
</tr>
<tr>
<td width="50%" valign="top">

**开发框架**

- [x] **Cordis**　用配置组合模型、工具、记忆和审批插件。
- [x] **MCP 与 ACP**　接入外部工具，也让其他客户端调用 Orsus 智能体。
- [x] **SDK**　可以用 TypeScript 和 Python 在自己的程序里启动会话。
- [ ] **插件调试器**　在一个面板里对照调用参数、权限请求和返回值。

</td>
<td width="50%" valign="top">

**实验组件**

- [x] **语音输入**　语音转成文字后留在草稿里，改好再发。
- [x] **空间知识**　从有权阅读的页面和会话里找答案，保留可查的引文。
- [x] **科研工具包**　规划消融实验，用 TeX 或 Quarto 整理报告。
- [ ] **虚拟形象**　让常驻智能体换上 Live2D 或 VRM 形象，说话时也有表情。

</td>
</tr>
</table>

<a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/client-ui-space-views/README.zh.md">空间视图</a> · <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/agent-team/README.zh.md">智能体团队</a> · <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/docs/architecture.zh.md">架构</a> · <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/README.zh.md">实验组件</a>

<p align="center"><img src="docs/assets/readme/team/section-5.webp" alt="" width="100%"></p>

## Dev Log · 迭代日志 <a id="dev-log"></a>

<table>
<tr><td nowrap>2026.12.27</td><td nowrap><a href="https://github.com/Moonweave-AI/orsus/releases/tag/v0.2.0-beta.5">v0.2.0-beta.5</a></td><td>群聊里也能叫来命令行智能体。每位搭档可以有自己的电脑、工作间隔和每日上限。</td></tr>
<tr><td nowrap>2026.12.26</td><td nowrap><a href="https://github.com/Moonweave-AI/orsus/releases/tag/v0.2.0-beta.4">v0.2.0-beta.4</a></td><td>40 个团子头像和智能体集群一起亮相。记忆有了关系图，应用里的新动静也能触发自动化。</td></tr>
<tr><td nowrap>2026.12.18</td><td nowrap><a href="https://github.com/Moonweave-AI/orsus/releases/tag/v0.2.0-beta.3">v0.2.0-beta.3</a></td><td>修好 macOS 电脑操作助手的构建，三个桌面平台都有了新安装包。</td></tr>
<tr><td nowrap>2026.12.18</td><td nowrap><a href="https://github.com/Moonweave-AI/orsus/tree/v0.2.0-beta.2">v0.2.0-beta.2</a></td><td>处理 macOS 打包问题，修复 Windows 电脑操作测试。</td></tr>
<tr><td nowrap>2026.12.18</td><td nowrap><a href="https://github.com/Moonweave-AI/orsus/tree/v0.2.0-beta.1">v0.2.0-beta.1</a></td><td>重新整理聊天和模型设置，补上消息与自主运行里的审批环节。</td></tr>
<tr><td nowrap>2026.12.07</td><td nowrap><a href="https://github.com/Moonweave-AI/orsus/releases/tag/v0.1.0-beta.1">v0.1.0-beta.1</a></td><td>Orsus 首次开放下载，同时支持 macOS、Windows 和 Linux。</td></tr>
<tr><td nowrap>2026.11</td><td nowrap><b>初具雏形</b></td><td>消息、项目和页面搬进同一个空间，桌面端渐渐有了今天的样子。</td></tr>
<tr><td nowrap>2026.10</td><td nowrap><b>搭起框架</b></td><td>引入 DeepSeek Harness，开始打磨 Orsus 的界面。</td></tr>
<tr><td nowrap>2026.07–08</td><td nowrap><b>最初的实验</b></td><td>从几位智能体共同完成一个任务开始，尝试记录各自的分工和工具调用。</td></tr>
</table>

<p align="center"><img src="docs/assets/readme/team/section-6.webp" alt="" width="100%"></p>

## Moonweave AI 的其他项目 <a id="moonweave"></a>

<table>
<tr>
<td valign="top" width="33%"><p><strong><a href="https://github.com/Moonweave-AI/virea">VIREA</a></strong></p>为虚拟角色生成和验证骨骼动作。</td>
<td valign="top" width="33%"><p><strong><a href="https://github.com/Moonweave-AI/cantilune-prelude">Cantilune Prelude</a></strong></p>用小模型研究多个智能体如何分工。</td>
<td valign="top" width="33%"><p><strong><a href="https://github.com/Moonweave-AI/moonweave-ai-agent-schema">Agent Ontology</a></strong></p>一张可以点开探索的智能体概念关系图。</td>
</tr>
<tr>
<td valign="top" width="33%"><p><strong><a href="https://github.com/Moonweave-AI/Ontotect">Ontotect</a></strong></p>为本体工程整理的一套智能体技能。</td>
<td valign="top" width="33%"><p><strong><a href="https://github.com/Moonweave-AI/awesome-list">Awesome List</a></strong></p>OpenAI 和 Anthropic 的技术文章选集。</td>
<td valign="top" width="33%"><p><strong><a href="https://github.com/Moonweave-AI/governance">Governance</a></strong></p>Moonweave 团队如何讨论提案、做决定和维护项目。</td>
</tr>
</table>

<p align="center"><a href="https://github.com/orgs/Moonweave-AI/repositories">浏览 Moonweave AI 的公开仓库</a></p>

<p align="center"><img src="docs/assets/readme/team/section-7.webp" alt="" width="100%"></p>

## 一起做 Orsus <a id="together"></a>

你最想把哪件小事交给 Orsus？也许是每周整理一次组会笔记，也许只是替你盯着一个等了很久的回复。

- 来 [GitHub Discussions](https://github.com/Moonweave-AI/orsus/discussions) 聊聊你的用法。哪一步最顺手，哪一步总得自己来？发截图前，记得遮住密钥和私人信息。
- 写了插件？给仓库加上 [`orsus-plugin`](https://github.com/topics/orsus-plugin) 话题，放一段能跑起来的例子，方便大家找到它。
- 也欢迎写篇小教程，或帮初来乍到的朋友解答一个问题。目前暂不接受外部 PR，详情见<a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/CONTRIBUTING.zh.md">贡献指南</a>。

<details>
<summary><b>开发者入口 · 架构与扩展</b></summary>

<p><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/architecture-dark.svg"><img src="docs/assets/readme/architecture-light.svg" alt="多个客户端连接使用 Cordis 插件的 Host，模型、工具、记忆和审批围绕会话运行。" width="100%"></picture></p>

桌面端、网页端、命令行和 SDK 共用 Host。配置决定加载哪些 Cordis 插件，会话日志按顺序追加，便于检查模型看到的上下文。

<a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/docs/architecture.zh.md">架构</a> · <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/docs/cordis-primer.zh.md">Cordis 入门</a> · <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/docs/user/guide/python-sdk.zh.md">Python SDK</a> · <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/experimental/README.zh.md">扩展包</a>

</details>

<details>
<summary><b>上游项目、品牌与许可</b></summary>

Orsus 由 Moonweave AI 独立开发和维护，最初基于开源项目 **DeepSeek Harness（DSH）**。上游文档、社区渠道和问卷归原项目所有。Orsus 的官方信息以本仓库为准。

功能录屏取自 Orsus，使用示例数据和预设的模型与 CLI 回复。

插件框架采用 [Cordis](https://github.com/cordiverse/cordis)，设计见 [*A Programming Paradigm for Spatiotemporal Composability*](https://arxiv.org/abs/2608.25512)。

代码按 [MIT 许可证](https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/LICENSE) 发布。角色名称和设计归各自权利人，分发插画前请检查权利。品牌标记归各自所有者。 <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/BRAND_GUIDELINES.zh.md">品牌指南</a> · <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/packages/client/ui-primitives/src/avatar/AVATAR-LICENSE.md">头像素材说明</a> · <a href="https://github.com/Moonweave-AI/orsus/blob/v0.2.0-beta.5/THIRD_PARTY_NOTICES.md">第三方声明</a> · [展板图标来源](docs/assets/readme/team/CREDITS.txt)

</details>

<p align="center"><b>给你也留了个位置。</b><br><a href="https://github.com/Moonweave-AI/orsus/discussions">加入讨论</a> · <a href="#top-orsus">回到顶部</a></p>

<p align="center"><img src="docs/assets/readme/team/everyone.webp" alt="队友们从页脚探出头。" width="100%"></p>
