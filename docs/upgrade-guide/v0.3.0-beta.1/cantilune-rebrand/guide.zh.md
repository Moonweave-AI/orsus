---
kind: upgrade-guide
description: "Cantilune 0.3.0-beta.1 将工作区包重命名为 @moonweaveai/cantilune*，将实体与桌面端 URI 协议从 dsh:// 和 dsh-app:// 迁移到 cantilune:// 和 cantilune-app://，并将客户端 localStorage 键从 dsh.* 迁移到 cantilune.*。"
---

# Cantilune 0.3.0-beta.1 品牌更名

[English](guide.md) | 中文

## 变更

所有 `@moonweaveai/dsh*` 工作区包在 `0.3.0-beta.1` 版本重命名为 `@moonweaveai/cantilune*`。使用旧名称 `@moonweaveai/dsh-*` 导入包入口或在 `cordis.yml` 中引用插件的调用方须更新为 `@moonweaveai/cantilune-*`。

规范实体与工作区引用现在生成 `cantilune://<kind>/<id>` 而非 `dsh://<kind>/<id>`，Inspector 目标使用 `cantilune://host` 与 `cantilune://cordis`。实体解析器、Markdown 渲染器和工作区领域解析器在读取时继续兼容旧版 `dsh://` URI，现有文档和会话仍可正常使用。

桌面端应用来源与文件媒体 URL 从 `dsh-app://` 变更为 `cantilune-app://`（包括 `cantilune-app://app/api/file`、`cantilune-app://bereal-widget` 和 `cantilune-app://yangshipin-widget`）。将 `window.location.origin` 或 `location.protocol` 与 `dsh-app:` 匹配的客户端代码或测试须更新为 `cantilune-app:`。

Web 启动页字标从 `HARNESS` 变更为 `CANTILUNE`。客户端 `localStorage` 偏好键从 `dsh.*` 迁移到 `cantilune.*`（`cantilune.keybindings.v1`、`cantilune.conversation`、`cantilune.conversation.contentWidth`、`cantilune.schedule.recent-time-zones.v1`、`cantilune.sidebar-right.v1`、`cantilune.sidebar.places.v1` 和 `cantilune.voice-input.microphone`）。现有浏览器中的 `dsh.*` 偏好在写入新的 `cantilune.*` 键之前仍会作为读取回退保留。

## 迁移

1. 将包依赖、TypeScript 导入和 `cordis.yml` 中的插件引用从 `@moonweaveai/dsh-*` 更新为 `@moonweaveai/cantilune-*`，随后运行 `pnpm install` 并重新构建工作区。
2. 将断言输出 `dsh://` 实体 URI 或 `dsh-app://` 桌面端来源的外部集成、提示词或测试夹具更新为 `cantilune://` 与 `cantilune-app://`。包含 `dsh://` 引用的历史文档无需改动，仍可正常解析。
3. 将直接读写或预置浏览器 `localStorage` 的自定义脚本或测试更新为新的 `cantilune.*` 键名（`cantilune.keybindings.v1`、`cantilune.conversation`、`cantilune.conversation.contentWidth`、`cantilune.schedule.recent-time-zones.v1`、`cantilune.sidebar-right.v1`、`cantilune.sidebar.places.v1`、`cantilune.voice-input.microphone`）。
4. 启动 Web 或桌面端应用验证升级结果：确认启动页显示 `CANTILUNE`，既有快捷键、侧边栏布局和草稿正常加载，并打开包含 `cantilune://` 与旧版 `dsh://` 实体链接的文档确认两者均能正常渲染。
