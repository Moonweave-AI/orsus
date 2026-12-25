---
kind: upgrade-guide
description: "orsus web 与 Desktop 现共享包含 org-system-profile 的单一 Web 组合，移除 ORSUS_DESKTOP_MINIMAL，并将三个已被工作区层覆盖的可选组合包移出 OPTIONAL_BUNDLES。"
---

# Web 与 Desktop 合并为单一 Web 组合

[English](guide.md) | 中文

## 变更

`orsus web`（`orsus --profile web`）与 `orsus <name> --from-default-profile web` 现在默认选中 `@moonweaveai/orsus-base`、`@moonweaveai/orsus-web-app` 与 `@moonweaveai/orsus-experimental-org-system-profile`（`WORKSPACE_BUNDLES`），与 Desktop 一致。加载 `$ORSUS_HOME/profiles/` 下已存且包含 `@moonweaveai/orsus-web-app` 的 profile 时，启动器会把 `@moonweaveai/orsus-experimental-org-system-profile` 直接插入到该层之后，并保持用户后续添加的组合包顺序不变。Desktop 已移除 `ORSUS_DESKTOP_MINIMAL` 与 `DESKTOP_DEFAULT_BUNDLES`。

`@moonweaveai/orsus-experimental-agent-team-profile`、`@moonweaveai/orsus-experimental-auto-review` 与 `@moonweaveai/orsus-experimental-plugin-market-bundle` 已由工作区层完整挂载。它们已从 `OPTIONAL_BUNDLES` 及 `@moonweaveai/orsus` CLI 依赖中移除；加载带有 `@moonweaveai/orsus-experimental-org-system-profile` 的已存 profile 时，会将它们从 `orsus.profile.bundles` 中移除，同时保持 `dependencies` 与不含工作区层的 profile 不变。在统一后的 Web 组合中，`org-system-profile` 启用 `ui-sidebar-browser`，在 `ui-plugin-manager` 上设置 `page: false`，并禁用 `ui-schedule`、`ui-sidebar-files` 与 `ui-permission`，改由 `client-ui-customize`、`client-ui-files` 与 `client-ui-session-workbench` 提供对应界面。

工作区组合把记录保存在数据库 `storages/orsus.sqlite` 中。`orsus web` 过去以 `storages/*.json` 文件保存的提醒、订阅源、数据树记录与工作记录会在首次启动时复制到其中。若 Desktop 使用同一主目录，双方的记录都会保留；键相同的记录以数据库中的值为准。这些文件保留在原处，之后不再读取。

## 迁移

1. 从启动脚本与环境配置中移除 `ORSUS_DESKTOP_MINIMAL`；`orsus web` 与 Desktop 均启动完整工作区组合。
2. 从初始化脚本中移除针对 Web 或 Desktop profile 的 `orsus plugin --profile web add @moonweaveai/orsus-experimental-org-system-profile` 以及对 `agent-team-profile`、`auto-review` 或 `plugin-market-bundle` 的 `add` 命令。已存的 Web 与 Desktop profile 会在下次加载时自动更新 `orsus.profile.bundles`。
3. 如果 `headless` 等非 Web profile 先前在未本地安装的情况下选用了 `agent-team-profile`、`auto-review` 或 `plugin-market-bundle`，请运行 `orsus plugin --profile headless add <package>` 让该 profile 自行持有依赖。
4. 运行 `orsus --profile web --dump-default-config`，确认输出中 `# == @moonweaveai/orsus-experimental-org-system-profile` 出现在 `@moonweaveai/orsus-web-app` 之后。
5. 打开一次“自定义 → 自动化”和“信息流”页面，确认提醒与订阅仍在。如果同一提醒因在两个应用中都设置过而出现两次，请删除其中一个。
