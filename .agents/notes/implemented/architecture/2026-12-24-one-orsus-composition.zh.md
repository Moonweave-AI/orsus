# Agent Note: Orsus 统一为单一 Web 组合

Status: implemented

[English](2026-12-24-one-orsus-composition.md) | 中文

## 问题

Orsus 曾有两种交互式启动：`orsus web` 只组合 `orsus-base` 与 `orsus-web-app`，缺少主页、收件箱、消息、项目、记忆、Swarm、自定义和已连接应用；而 Desktop 除非设置 `ORSUS_DESKTOP_MINIMAL=1` 关闭，否则都会额外叠加 `@moonweaveai/orsus-experimental-org-system-profile`。启动 Web 的用户得到的是缺少产品功能的缩减组合，可选组合包也不得不同时兼容两棵不一致的 Web 配置树。

## 决策

Orsus 只交付一种 Web 组合。[`packages/boot/app-boot/src/profile.ts`](../../../../packages/boot/app-boot/src/profile.ts) 中的 `PROFILE_TEMPLATES.web` 依次叠加 `@moonweaveai/orsus-base`、`@moonweaveai/orsus-web-app` 与 `WORKSPACE_BUNDLES`（`@moonweaveai/orsus-experimental-org-system-profile`），并移除 `ORSUS_DESKTOP_MINIMAL` 与 `DESKTOP_DEFAULT_BUNDLES`。

`withWorkspaceBundles` 与 `loadProfile` 会在包含 Web 界面的已存 profile 中，把 `WORKSPACE_BUNDLES` 直接插入到 `@moonweaveai/orsus-web-app` 之后，保持用户后续添加的组合包顺序不变；Desktop 的 profile 加载器执行同样的补齐。其配置行已由工作区层完整挂载的三个组合包——`@moonweaveai/orsus-experimental-agent-team-profile`、`@moonweaveai/orsus-experimental-auto-review` 与 `@moonweaveai/orsus-experimental-plugin-market-bundle`——退出 `OPTIONAL_BUNDLES` 与 `apps/cli` 依赖，进入 `COVERED_BY_WORKSPACE_BUNDLES`：当 `WORKSPACE_BUNDLES` 存在时，`dropRetiredBundles` 将它们从已存组合包列表中移除，在不含工作区层的 profile 中保留它们，且完全不改动 `dependencies`。`voice-input-bundle` 按 id 覆盖 `speech-to-text`，而 `client-ui-screen-bar` 显式固定 `sherpa-streaming-local`；`tool-worktree` 在工作区层已有的 `worktree` 行之上只插入 `tool-worktree`。

[`verify-default-product-isolation`](../../../../scripts/verify-default-product-isolation.ts)、[`check-workspace-constraints`](../../../../scripts/check-workspace-constraints.ts)、[`installed-product-isolation`](../../../../scripts/release/installed-product-isolation.ts) 与 Web 运行时隔离 smoke 继续保持基础依赖图、非实验包与 `orsus-web-app` 不含实验依赖，同时在 `OPTIONAL_BUNDLES` 之外精确接受 `WORKSPACE_BUNDLES`（[隔离策略](../process/2026-09-12-default-product-experimental-isolation.zh.md)、[可选组合包](../process/2026-09-15-shipped-optional-bundles.zh.md)）。

## 考虑过的替代方案

**保持组织层为可选项。** 能保留较小的 `orsus web` 配置树，但会让 CLI Web 启动缺失产品的核心工作区功能，并迫使可选组合包、页面和测试长期维护两套分叉的 Web 组合。

**立即将工作区层的所有包移出 `packages/experimental/` 并重命名。** 无需 `WORKSPACE_BUNDLES` 就能通过未修改的隔离门禁，但会把大规模包重命名与发布面迁移同启动统一混在一起，而该层内的多项能力本身仍处于实验阶段。

## 后果

每次 Web 与 Desktop 启动都交付相同的组合和可选组合包目标，已存的 Web 与 Desktop profile 原地完成升级。首次 Web 启动加载的插件多于原先的双组合包树。`headless`、`sdk`、`sdk-minimal` 与 `acp` 启动保持不变。
