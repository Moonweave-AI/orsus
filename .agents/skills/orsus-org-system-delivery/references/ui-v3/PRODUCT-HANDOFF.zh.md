# Orsus UI v5 产品交接

`org/integration` 已快进合并 `org/ui-alignment`。本表覆盖合并后继续调整的实际 Web 与桌面产品。逐项记录区分隔离 Host、回放、完整 Web 与原生桌面。[UI v5 设计规范](V5-SPEC.md)

## 本次代码交付

最新一轮产物构建通过七项，共发布 1,178 个客户端产物。此后补入任务运行活动、会话返回路径、Space 数据库时间轴与属性侧栏、规划日期与时间输入、岗位指派与交接、试用期决定及插件移除样式。项目依赖按真实状态计数，时间线显示已存日期和今天线。会话工具组汇总实际调用、错误、变更文件和已记录的耗时。按使用者要求，浏览器巡检、截图和批量测试已停止。下表反映已保存的实拍，最新源码的页面验收由使用者执行。

## 逐页对照

| 对象 | 总数 | 对应状态有图 | 近似状态有图 | 其他或缺图 | 布局接近 | 关键结果已验证 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 页面 | 92 | 34 | 58 | 0 | 56 | 16 |
| 流程步骤 | 173 | 77 | 96 | 0 | 68 | 46 |
| 控件 | 189 | 113 | 76 | 0 | 79 | 38 |

每项分别记录产品取景状态、布局和关键操作结果。控件另计，其中包含 Design Lab 后续新增的七项组织与常驻成员控件。四个诊断页面只供设计调试。每一行标注实际取景环境，专项组件和完整 Web 构建可分别筛选。[逐项清单](CHECKPOINT-COVERAGE.tsv)

## 八条验收路径

| 路径 | 已验证 | 接手入口 |
| --- | --- | --- |
| 侧栏、文件和会话 | Files、Space 与 Sessions 入口，桌面与手机导航、返回栈、原生文件预览。冷会话能 Fork、置顶、归档、恢复和撤销删除，刷新后仍能找到原记录。 | `packages/client/ui-layout`、`ui-sidebar*`、`ui-workspace` |
| 项目与任务 | 本地真实模型起草里程碑和任务，采纳后能打开任务。项目图完成缩放、展开、拖动固定、释放及打开任务再返回。已验证任务回收站、看板上限以及两名不同成员提交和验收任务。本轮隔离 Host 中，智能体实际执行并提交了带版本的产物，由独立成员完成验收。 | `packages/client/ui-space/src/client/SpaceProject*`、`SpaceTeamWorkbench*`、`packages/api/space-controller` |
| Space、文档、频道 | 真实邀请与密码替换、评论解决、版本恢复、数据库五种视图、页面恢复和永久删除均有读回。跨身份频道未读实测由 3 降至 1，另一频道保留 1。 | `packages/client/ui-space`、`packages/experimental/{space-chat,client-ui-space-chat,space-peer-auth}` |
| 组织与常驻智能体 | 树形和列表；岗位、成员和招聘；配置模型、多行提示词、Skill、MCP 与插件；已批准的离职继续至六阶段归档，复聘后读回同一成员身份。 | `packages/experimental/{client-ui-org,client-ui-resident,resident-profile-controller,workforce}` |
| Signals、Dashboards、Goals | 信号四种处置，转任务后回读项目与负责人；四项指标下钻；普通成员可只读访问共享仪表盘，撤销后访问消失；真实指标摘要保存并刷新读回。北极星、目标与关键结果更新已验证。 | `packages/experimental/client-ui-goals-dashboards`、`packages/client/ui-goal` |
| 自动化 | 创建并修改真实规则，恢复旧修订产生新版本；实际定时任务可暂停、恢复、执行和撤销移除。 | `packages/experimental/{automations,client-ui-goals-dashboards}`、`packages/client/ui-schedule` |
| 首页、收件箱、Planner | 全新 Space 的清单从 0/5 到 2/5，隐藏和显示均可持久化。真实任务从托盘拖入，调整时长后刷新读回；时间冲突可移至下一空档。断线时只读保留已获授权的首页，重新认证失败后清除。 | `packages/experimental/client-ui-home-inbox`、`packages/experimental/space-peer-auth` |
| 插件、隐私、认证 | 已安装插件配置可保存，移除在八秒内可撤销，超时后真实卸载。隐私开关刷新后保留。隔离邮箱完成密码重置；退出再登录保留草稿；原生本地所有者进入 Space 已验证。 | `packages/client/{ui-plugin-manager,ui-settings-general,ui-settings-account}`、`apps/desktop` |

## 本轮可复核的操作

| 产品入口 | 操作与读回 |
| --- | --- |
| 频道与任务抽屉 | 新建标题与 Lab 均距顶缘 23px。频道首个输入框距顶缘 122px，任务为 126px，Lab 为 124px。Escape 恢复创建按钮焦点，面包屑可返回原频道或任务页。 |
| 任务内的智能体计划 | 真实规划会话生成三个步骤。采纳其中两个后，执行会话的实际提示词包含所选步骤，舍弃的步骤未进入运行。宽屏与 390px 的评审界面均已实拍。一次独立验收的执行记录显示 12,904 个 token，提供方未报价时费用留空。 |
| 组织、成员与模板 | 从树形组织图创建真实总线交接，验证已送达、冻结及恢复。所有者导出 Markdown 模板并回导，同一条目的重复导入复用原招聘申请，审批和试用沿用原流程。 |
| 目标和洞察 | 在目标内添加关键成果并绑定真实共享任务，隔离 Space 中两个可读任务完成一个，读回 50%。仪表盘近七天取到 22 个采样点，最新值为 62%。 |
| 个人规划及收件箱 | 手机可点按 15 分钟时间块内的 24px 编辑按钮。审批在撤销窗口结束后提交；点击撤销、按 Z 或离开收件箱时 Host 收到零次批准请求，等待到期后收到一次。 |
| 插件、账号与登录 | 安装入口区分包名、Git、压缩包和本地路径，Host 对不存在的路径给出错误。账号使用真实会话记录展示每周与累计用量。隔离浏览器用本地签名身份提供方完成 Space SSO，绑定正确成员。 |
| 桌面窗口 | macOS 隔离开发版在有运行任务和草稿时显示真实退出确认，保留后台后从 Dock 重新打开同一窗口，任务与未发送草稿保留。 |
| 定时和规则创建器 | 从新建菜单分别进入两类专用会话，冷启动期间恢复上次会话也能打开正确的创建器。定时草稿在用户点击启用前保持暂停。规则只在用户选择适用范围并批准后创建，刷新后能打开已启用的规则。 |
| 独立定时表单 | 新建后可修改原定时任务，重新打开能读回频率和指令。新建和编辑共用固定操作栏，390px 深色视图可以滚动到全部字段。 |
| Space 登录和邀请 | 名称密码与单点登录各有独立标签，只有当前 Space 配置可信提供方后才能发起跳转。Space 登录使用深紫品牌区，受邀成员使用浅蓝人物插画。本机所有者可以直接进入自己的 Space。 |

## Desktop 启动故障

构建曾短暂删去运行中的 Desktop Host 需要的 13 个插件入口。现在客户端先在同卷临时目录构建，然后先发布分块、最后替换入口。模块服务为正在加载旧页面的浏览器保留紧邻上一版的可达哈希分块。一次完整构建中对 13 个入口采样 1,731 次，全部可读并完成替换。另在同一真实 Web Host 连续发布两次，验证了旧版分块可访问、无关分块被拒绝和旧版过期。主要实现位于 `packages/client/tsdown.client.ts` 和 `packages/client/modules/src/index.ts`。Desktop 弹窗保留可操作的原因，完整堆栈仍写入诊断日志。

## 测试数据与外部服务

带写入的实拍使用独立数据目录。标准开发版保留原有用户配置。此前清理后的活动项目、任务和页面均读为零。[频道附件存储迁移](../../../../../docs/upgrade-guide/v0.2.1-rc.2/chat-attachment-storage/guide.zh.md)

后续浏览器验收使用后台 Chromium 和应用内目录选择器。隔离 macOS 副本已完成两次冷启动、六次渲染器重载及一次离线恢复，均能回到同一会话并保留草稿。副本随后已退出。

本地身份提供方可签发真实 SAML 响应，本地账号 Broker 可完成浏览器回调。外部 OAuth、企业自有身份提供方及真实账单额度需要对应的服务与测试身份。支付入口的实拍只验证打开流程。

## 合入分支时的回归记录

下列结果来自 `org/ui-alignment` 合入时的独立测试。

| 流程 | 验证结果 | 复验入口 |
| --- | --- | --- |
| A5 登录过期 | 1280 × 820 的 Chromium 窗口里，过期提示出现后草稿仍可见且只读。右侧登录面板可以收起。本地邮箱密码登录成功后，可在当前窗口继续编辑同一草稿。 | `apps/web/tests/account-login.e2e.ts` 中的 `keeps the draft` 用例 |
| C5/C6 项目任务 | 在团队发送任务后，智能体执行并提交产物。待验收面板保留原运行入口。系统拒绝执行者自验和访客验收，独立成员的验收回执绑定其身份和提交版本。模型输出使用录制数据。 | `packages/api/space-controller/tests/execution.e2e.ts`、`packages/client/ui-space/tests/team-workbench.client.spec.tsx` |
| D3 文件变更 | 9 项浏览器用例通过，覆盖历史回放、打开文件、单项与批量接受及刷新读回。工作区预期包含录制任务生成的 `app.local`，回放只对运行时元数据中两处旧产品名进行兼容。 | `apps/web/tests/changed-files-turn.e2e.ts` |
| 频道附件 | 从原生文件选择器上传 PNG 后可在频道打开预览。下载文件与上传字节一致。移除当前成员后预览关闭，原对象 URL 也无法继续读取。 | `apps/web/tests/channel-duty.e2e.ts`、`apps/web/tests/channel-attachment.ts` |
| D5 频道职责 | Chromium 中从频道发送请求后可见常驻智能体回复。转交会保留原回合；升级写入指定成员收件箱；冻结保存到该智能体的原始 Session。测试使用隔离 Host、真实频道与常驻成员服务，以及可重复的本地模型适配器。 | `apps/web/tests/channel-duty.e2e.ts` |

可用 `pnpm run test:web <用例文件>` 运行浏览器用例。将 `ORSUS_ALIGNMENT_SCREENSHOTS` 设为已有目录可保存登录恢复和频道附件截图，`ORSUS_DUTY_SCREENSHOTS` 用于保存职责菜单、转交、升级和冻结四种状态。外部 OAuth、远端 Space SSO 和真实账单仍需单独验收。

## 本地复验

从仓库根目录运行。Web 目录选择器 overlay 用于可重复的浏览器验收。真实 Desktop 启动命令沿用仓库脚本。

```sh
pnpm install --frozen-lockfile
pnpm run build:artifacts
pnpm run build:check
pnpm exec tsx scripts/verify-client-ui-i18n.ts
git diff --check
pnpm orsus web --patch packages/experimental/org-system-profile/cordis.patch.yml --patch apps/web/tests/pin-browse-picker.overlay.yml --no-open
# 在另一终端打开开发版
pnpm run start:desktop
```

上一轮交接的定向单元测试按每个测试文件最近一次有效结果去重，覆盖 86 个包或应用、1,022 个文件，18,055 项通过、1 项预期失败、0 项意外失败、0 项跳过。这是多次真实运行汇总，不包含上述历史 Web 回放。包内可用 `pnpm exec vitest run <包路径>/tests` 定向复查。[逐包统计](CHECKPOINT-TESTS.tsv)

该历史提交的 `build:artifacts` 七项通过，用时 175.13 秒，记录了 1,178 个客户端产物。随后 `build:check` 的 Host 和 Client 两项聚合类型检查均通过，用时 71.52 秒。国际化检查扫描了 1,280 个客户端源文件，未发现违规。账号 UI 测试另行复跑 30/30 通过，Typert 编译入口分析的四项定向回归均通过。

该提交的标准开发版使用原数据目录，曾正常退出、重新启动并打开中文首页。首页 Host 请求返回 HTTP 200。首页、组织、频道、插件管理和市场五个模块的修订均与构建产物一致。组织 profile 的 32 项和随安装提供的插件市场的 2 项均已启用，市场沿用已有来源。

本机可在 Codex 可视化目录的 `逐页对照/index.html` 离线查看设计图、实拍和差异，`质量与流程.html` 提供八条路径的截图。远端交接清单保留稳定的页面与步骤编号，不依赖本机认证 URL、浏览器数据或临时目录。
