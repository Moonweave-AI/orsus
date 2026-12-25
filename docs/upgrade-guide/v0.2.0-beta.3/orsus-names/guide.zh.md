---
kind: upgrade-guide
description: "插件设置、导出、环境变量、技能和已保存地址中剩余的 `dsh` 与 `Dsh` 名称改为 `orsus` 与 `Orsus`。"
---

# 剩余的 DSH 名称改为 Orsus

[English](guide.md) | 中文

## 变更

以下变更影响仍在使用旧名称的配置补丁、插件、SDK 调用方和脚本。

- `attachment-local`、`credentials-local`、`shell-env`、`skill-filesystem` 和 `subagent-orsus-sdk` 的 `dshHome` 设置改为 `orsusHome`，`subagent-orsus-sdk` 的 `dshBin` 改为 `orsusBin`。使用旧键的配置补丁仍然有效；直接传入配置的代码必须使用新键。
- TypeScript SDK 的启动选项 `dshBin` 和 `dshHome` 改为 `orsusBin` 和 `orsusHome`。Python SDK 两种写法均接受。
- 未设置 `providerName` 时，`subagent-orsus-sdk` 使用的提供方名称由 `dsh-sdk` 改为 `orsus-sdk`。
- 名称为 `Dsh…`、`dsh…` 或 `…Dsh…` 的 TypeScript 导出改用 `Orsus` 或 `orsus`，例如 `resolveOrsusHome`、`orsusHomePath`、`OrsusManifest` 和 `getOrsusRuntimeVersion`。配置补丁中的 `!!js` 表达式仍可调用 `dshHomePath`。
- 本仓库附带的技能命名为 `orsus-…`。
- macOS 辅助程序读取 `ORSUS_CUA_HEADLESS`，不再读取 `DSH_CUA_HEADLESS`。
- 会话引用写作 `orsus-session:`，侧栏内容写作 `orsus-resource://`。
- 空间中删除的文件移入 `.orsus-trash`。
- 持久终端的提示符为 `orsus> `。
- OpenTelemetry span `dsh.agent.step` 以及属性 `dsh.turn.*`、`dsh.step.*` 和 `dsh.tool.*` 改为以 `orsus.` 开头。

旧版本的数据仍可读取：`dsh.*` 下的浏览器偏好与草稿、登录 Cookie、`dsh-session:` 与 `dsh-resource://` 地址、`dsh://` 链接、`.dsh-trash` 中的文件、`.dsh/skills` 中的项目技能、位于 `~/.dsh` 的主目录，以及变量 `DSH_HOME`、`DSH_AGENTS_HOME` 和 `DSH_API_KEY`。插件清单仍可声明 `dsh` 和 `engines.dsh`。

## 迁移

1. 在注册这些插件的代码中，将 `dshHome` 改为 `orsusHome`，将 `dshBin` 改为 `orsusBin`。下次编辑 `cordis.patch.yml` 和叠加配置时也作同样修改。
2. 如需继续旧版本创建的委派会话，请在 `subagent-orsus-sdk` 配置中设置 `providerName: dsh-sdk`。
3. 在插件和 SDK 调用方中重命名导入的符号，然后运行类型检查：每个剩余的旧名称都会报告为缺失的导出。
4. 在脚本中重命名 `DSH_CUA_HEADLESS`。在提示词和自动化中，将 `dsh-…` 技能名替换为 `orsus-…`，并匹配终端提示符 `orsus> `。在仪表盘和告警中，改为查询以 `orsus.` 开头的 span 和属性名称。
5. 启动一次该配置以确认：会话、凭据和技能应全部列出。
