# Cantilune UI v5 产品交接

本节点对应 `org/integration`。设计基准见 [V5-SPEC.md](V5-SPEC.md)。本次集成包含分支上已有的 Design Lab 和 Host Remote 工作，以及随后对实际 Web 和 Desktop 产品的改动。逐项验证覆盖多个构建和隔离配置，不能据此认定每一项都在同一份 Desktop 产物上跑过。

## 完成度

| 对象 | 对应状态有实拍 | 近似状态有实拍 | 缺图 |
| --- | ---: | ---: | ---: |
| 产品页面 | 90 | 2 | 0 |
| 交互流程步骤 | 143 | 29 | 1 |

上表按功能与实际取景统计。同一批证据采用更严格的视觉标准时，92 页中的 89 页、173 步中的 141 步判为对应。空数据、语言、原生窗口差异和外部身份提供方均可能改变画面。接手人可按编号查找 92 页及 173 步，区分对应、近似和缺图。[逐项清单](CHECKPOINT-COVERAGE.tsv)

## 八条验收路径

| 路径 | 已验证 | 接手入口 |
| --- | --- | --- |
| 侧栏、文件和会话 | Files、Space 与 Sessions 入口，桌面与手机导航、返回栈、原生文件预览。冷会话能 Fork、置顶、归档、恢复和撤销删除，刷新后仍能找到原记录。 | `packages/client/ui-layout`、`ui-sidebar*`、`ui-workspace` |
| 项目与任务 | 本地真实模型起草里程碑和任务，采纳后能打开任务。项目图完成缩放、展开、拖动固定、释放及打开任务再返回。已验证任务回收站、看板上限以及两名不同成员提交和验收任务。自动执行的独立验收仍需补证。 | `packages/client/ui-space/src/client/SpaceProject*`、`SpaceTeamWorkbench*`、`packages/api/space-controller` |
| Space、文档、频道 | 真实邀请与密码替换、评论解决、版本恢复、数据库五种视图、页面恢复和永久删除均有读回。跨身份频道未读实测由 3 降至 1，另一频道保留 1。 | `packages/client/ui-space`、`packages/experimental/{space-chat,client-ui-space-chat,space-peer-auth}` |
| 组织与常驻智能体 | 树形和列表；岗位、成员和招聘；配置模型、多行提示词、Skill、MCP 与插件；已批准的离职继续至六阶段归档，复聘后读回同一成员身份。 | `packages/experimental/{client-ui-org,client-ui-resident,resident-profile-controller,workforce}` |
| Signals、Dashboards、Goals | 信号四种处置，转任务后回读项目与负责人；四项指标下钻；普通成员可只读访问共享仪表盘，撤销后访问消失；真实指标摘要保存并刷新读回。北极星、目标与关键结果更新已验证。 | `packages/experimental/client-ui-goals-dashboards`、`packages/client/ui-goal` |
| 自动化 | 创建并修改真实规则，恢复旧修订产生新版本；实际定时任务可暂停、恢复、执行和撤销移除。 | `packages/experimental/{automations,client-ui-goals-dashboards}`、`packages/client/ui-schedule` |
| 首页、收件箱、Planner | 全新 Space 的清单从 0/5 到 2/5，隐藏和显示均可持久化。真实任务从托盘拖入，调整时长后刷新读回；时间冲突可移至下一空档。断线时只读保留已获授权的首页，重新认证失败后清除。 | `packages/experimental/client-ui-home-inbox`、`packages/experimental/space-peer-auth` |
| 插件、隐私、认证 | 已安装插件配置可保存，移除在八秒内可撤销，超时后真实卸载。隐私开关刷新后保留。隔离邮箱完成密码重置；退出再登录保留草稿；原生本地所有者进入 Space 已验证。 | `packages/client/{ui-plugin-manager,ui-settings-general,ui-settings-account}`、`apps/desktop` |

## Desktop 启动故障

构建曾短暂删去运行中的 Desktop Host 需要的 13 个插件入口。现在客户端先在同卷临时目录构建，然后先发布分块、最后替换入口。模块服务为正在加载旧页面的浏览器保留紧邻上一版的可达哈希分块。一次完整构建中对 13 个入口采样 1,731 次，全部可读并完成替换。另在同一真实 Web Host 连续发布两次，验证了旧版分块可访问、无关分块被拒绝和旧版过期。主要实现位于 `packages/client/tsdown.client.ts` 和 `packages/client/modules/src/index.ts`。Desktop 弹窗保留可操作的原因，完整堆栈仍写入诊断日志。

## 继续验证

1. **D5-02 是唯一没有修改后截图的流程步骤。** 频道消息已进入真实 Host，但在已测的保留会话上，Duty 返回 `triage-noop`。校验修复已有定向测试；下一次应在最终产物上，向确实绑定该频道职责的测试成员发起请求，等到真正出现智能体回合，再测试重分配、升级、冻结并截图。没有该回合时不能标记通过。
2. **D3 历史回放另有失败。** 已恢复录制时的模型身份。严格比较仍发现运行时上下文文案发生变化，旧工作区预期还漏列了脚本实际创建的 `app.local`。原生文件差异的单项标记、批量接受、刷新回读与清空已另行实测。保留严格断言及历史记录。复核入口为 `apps/web/tests/changed-files-turn.e2e.ts`。
3. **补齐同一版本的跨端和条件状态。** 对最终构建重跑频道附件选择与权限、过期后保留草稿的内联提示，以及由智能体执行任务后提交、独立成员验收的全链路。外部 OAuth 成功态、远端 Space SSO 与真实账单额度需要已配置的服务和获授权的测试身份。本地 Broker 和本地邮箱的结果只覆盖各自链路。
4. **正式数据与 QA 数据分开。** 用户原开发版的活动项目、任务和页面在清理后均读为零，回收站保留可恢复记录。后续含删除、成员移除或设置修改的测试继续使用独立的 QA 数据目录。Chat 附件的存储版本变更见[迁移指南](../../../../../docs/upgrade-guide/v0.2.1-rc.2/chat-attachment-storage/guide.zh.md)。

## 2026-11-25 分支复验

以上清单记录 v5 合入时的状态。下列用例在独立本地数据目录运行，可从仓库根目录复验。

| 流程 | 验证结果 | 复验入口 |
| --- | --- | --- |
| A5 登录过期 | 1280 × 820 的 Chromium 窗口里，过期提示出现后草稿仍可见且只读。右侧登录面板可以收起。本地邮箱密码登录成功后，可在当前窗口继续编辑同一草稿。 | `apps/web/tests/account-login.e2e.ts` 中的 `keeps the draft` 用例 |
| C5/C6 项目任务 | 在团队发送任务后，智能体执行并提交产物。待验收面板保留原运行入口。系统拒绝执行者自验和访客验收，独立成员的验收回执绑定其身份和提交版本。模型输出使用录制数据。 | `packages/api/space-controller/tests/execution.e2e.ts`、`packages/client/ui-space/tests/team-workbench.client.spec.tsx` |
| D3 文件变更 | 9 项浏览器用例通过，覆盖历史回放、打开文件、单项与批量接受及刷新读回。工作区预期包含录制任务生成的 `app.local`，回放只对运行时元数据中两处旧产品名进行兼容。 | `apps/web/tests/changed-files-turn.e2e.ts` |
| 频道附件 | 从原生文件选择器上传 PNG 后可在频道打开预览。下载文件与上传字节一致。移除当前成员后预览关闭，原对象 URL 也无法继续读取。 | `apps/web/tests/channel-duty.e2e.ts`、`apps/web/tests/channel-attachment.ts` |
| D5 频道职责 | Chromium 中从频道发送请求后可见常驻智能体回复。转交会保留原回合；升级写入指定成员收件箱；冻结保存到该智能体的原始 Session。测试使用隔离 Host、真实频道与常驻成员服务，以及可重复的本地模型适配器。 | `apps/web/tests/channel-duty.e2e.ts` |

可用 `pnpm run test:web <用例文件>` 运行浏览器用例。将 `DSH_ALIGNMENT_SCREENSHOTS` 设为已有目录可保存登录恢复和频道附件截图，`DSH_DUTY_SCREENSHOTS` 用于保存职责菜单、转交、升级和冻结四种状态。外部 OAuth、远端 Space SSO 和真实账单仍需单独验收。

## 构建与复验

从仓库根目录运行。Web 目录选择器 overlay 用于可重复的浏览器验收。真实 Desktop 启动命令沿用仓库脚本。

```sh
pnpm install --frozen-lockfile
pnpm run build:artifacts
pnpm run build:check
pnpm exec tsx scripts/verify-client-ui-i18n.ts
git diff --check
pnpm dsh web --patch packages/experimental/org-system-profile/cordis.patch.yml --patch apps/web/tests/pin-browse-picker.overlay.yml --no-open
# 在另一终端打开开发版
pnpm run start:desktop
```

定向单元测试按每个测试文件最近一次有效结果去重，覆盖 86 个包或应用、1,022 个文件，18,055 项通过、1 项预期失败、0 项意外失败、0 项跳过。这是多次真实运行汇总，不包含上述历史 Web 回放。包内可用 `pnpm exec vitest run <包路径>/tests` 定向复查。[逐包统计](CHECKPOINT-TESTS.tsv)

交接构建的 `build:artifacts` 七项通过，用时 175.13 秒，记录了 1,178 个客户端产物。随后 `build:check` 的 Host 和 Client 两项聚合类型检查均通过，用时 71.52 秒。国际化检查扫描了 1,280 个客户端源文件，未发现违规。账号 UI 测试另行复跑 30/30 通过，Typert 编译入口分析的四项定向回归均通过。

标准开发版继续使用原数据目录，已正常退出、重新启动并打开中文首页。首页 Host 请求返回 HTTP 200。首页、组织、频道、插件管理和市场五个模块的修订均与构建产物一致。组织 profile 的 32 项和随安装提供的插件市场的 2 项均已启用，市场沿用已有来源。

本机可在 Codex 可视化目录的 `逐页对照/index.html` 离线查看设计图、实拍和差异，`质量与流程.html` 提供八条路径的截图。远端交接清单保留稳定的页面与步骤编号，不依赖本机认证 URL、浏览器数据或临时目录。
