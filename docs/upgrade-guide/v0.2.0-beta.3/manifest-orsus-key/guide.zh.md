---
kind: upgrade-guide
description: "仓库门禁与生成脚本现仅从 `package.json` 顶层 `orsus` 字段读取包元数据，不再回退读取旧的 `dsh` 键。"
---

# 包元数据脚本要求使用 `package.json#orsus`

[English](guide.md) | 中文

## 变更

十一个仓库门禁、目录生成与开发脚本（`scripts/browser-bundled-externals.ts`、`scripts/check-workspace-constraints.ts`、`scripts/dev-web.ts`、`scripts/doc-standard.spec.ts`、`scripts/gen-official-bundle-catalog.ts`、`scripts/gen-session-format-catalog.ts`、`scripts/local-bundle-registry.ts`、`scripts/optional-bundles.spec.ts`、`scripts/verify-client-packages.ts`、`scripts/verify-cordis-config.ts` 与 `scripts/verify-package-dependencies.ts`）在读取 `client`、`bundle`、`profile` 或 `sessionFormatMigration` 元数据时，不再回退到 `manifest.dsh`。

此前这些脚本使用 `manifest.orsus ?? manifest.dsh`，会掩盖工作区清单与生成目录中尚未迁移的顶层 `dsh` 块。现在仅在 `dsh` 下声明元数据的清单会被这些脚本视为缺少相应元数据。运行时对历史用户安装且由 `dsh` 签名的归档读取以及现有 `app-boot` 配置文件规范化行为保持不变。

## 迁移

1. 在由仓库脚本处理的每个工作区包清单、扩展包清单和本地配置文件 `package.json` 中，将顶层 `"dsh"` 元数据对象重命名为 `"orsus"` 并删除 `"dsh"`。
2. 将任何直接读取 `manifest.dsh` 的自定义仓库脚本或测试夹具改为读取 `manifest.orsus`。
3. 运行 `node --import tsx/esm scripts/verify-u0-ownership.ts`、`node --import tsx/esm scripts/verify-client-packages.ts`、`node --import tsx/esm scripts/verify-package-dependencies.ts` 和 `node --import tsx/esm scripts/verify-cordis-config.ts`，确认不存在 `U0-G08` 的 `legacy-dsh-manifest-key` 或 `script-dsh-fallback` 违规。
