# Orsus 编辑器工具

[English](README.md) | 中文

可以提问、讨论实验结果或请求修改建议。请在编辑器所在机器上安装 Orsus，并运行 `orsus --profile headless --help`。工具在临时目录中启动 `orsus --profile headless -`，通过标准输入提交确认过的文本，不会自动应用修改。命令行使用自己的配置、工具、权限和会话存储。临时目录不能隔离其他文件。请使用可信的安装路径，发送前检查预览是否含有敏感信息。取消对话框不会发送内容。

## VS Code

按照[扩展说明](vscode/README.zh.md)安装。使用 **Orsus: Ask Without Code** 直接提问、**Orsus: Ask About Selection** 分享选区或 **Orsus: Preview a Change to Selection** 预览修改。可在输出面板查看结果，在未命名缓冲区中比较修改。

## JetBrains

需要图形桌面和带 Tk 的本地 Python 3.9 或更新版本。在 **设置 → 工具 → 外部工具** 中按以下设置添加[本地外部工具](https://www.jetbrains.com/help/idea/configuring-third-party-tools.html)。替换示例中的绝对路径，保留[选区宏](https://www.jetbrains.com/help/idea/built-in-macros.html)。

- 名称 — `Ask Orsus`
- 程序 — `/absolute/path/to/python3`
- 工作目录 — `/absolute/path/to/editors`
- 参数 — `-I "/absolute/path/to/editors/editor.py" --cli "/absolute/path/to/orsus" --jetbrains "$FilePath$" $SelectionStartLine$ $SelectionStartColumn$ $SelectionEndLine$ $SelectionEndColumn$`
- 启用输出控制台。

保存 UTF-8 文件，选中一段连续的代码，然后选择 **工具 → 外部工具 → Ask Orsus**。适配器按 [IDE 从 1 开始计数的坐标](https://github.com/JetBrains/intellij-community/blob/master/platform/macro/src/com/intellij/ide/macro/EditorMacro.java)读取已保存的文件。确认对话框中可以修正或删除选区并输入问题。点击 **Send**，在控制台查看回答。也可以添加第二个不带代码的命令，省略 `--jetbrains` 和后面的所有参数。

## Neovim

需要 Neovim 0.11 或更新版本，图形桌面、Python 3.9 或更新版本和 Tk 必须与编辑器位于同一机器。将 `orsus.vim` 与 `editor.py` 放在同一目录，替换以下路径并加入 `init.vim`。按键映射通过 [getregion 和 jobstart](https://github.com/neovim/neovim/blob/v0.11.4/runtime/doc/vimfn.txt) 将缓冲区选中的文本传给本地确认对话框。

```vim
let g:orsus_python = '/absolute/path/to/python3'
let g:orsus_executable = '/absolute/path/to/orsus'
execute 'source ' . fnameescape('/absolute/path/to/editors/orsus.vim')
xmap <leader>oa <Plug>(OrsusSelection)
```

使用 `:OrsusAsk` 直接提问，或在可视模式按 `<leader>oa`。编辑预览内容和问题，点击 **Send**。结果显示在临时分屏中，不会修改源文件。

## Cursor、Cline 和 Continue

本地 [MCP 标准输入输出](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)适配器仅提供 `ask_orsus` 工具。需要图形桌面、Python 3.9 或更新版本、Tk 和已安装的 Orsus 命令行工具。将 `mcp_stdio.py` 与 `editor.py` 放在同一目录。替换下方绝对路径，保留已有服务器，关闭自动批准。客户端配置中无需填写密钥。已安装的 headless 配置需要有可用的模型。

[Cursor](https://cursor.com/guides/coding-agent-mcp) 用户可在可信项目的 `.cursor/mcp.json` 中合并以下配置。[Cline](https://docs.cline.bot/mcp/mcp-overview) 用户请打开 **MCP Servers → Configure → Configure MCP Servers**，将最后一个参数改为 `Cline`。

```json
{
  "mcpServers": {
    "orsus-review": {
      "command": "/absolute/path/to/python3",
      "args": ["-I", "-B", "/absolute/path/to/editors/mcp_stdio.py", "--cli", "/absolute/path/to/orsus", "--client", "Cursor"]
    }
  }
}
```

[Continue](https://docs.continue.dev/reference) 用户请将以下服务器加入当前 `config.yaml` 并使用智能体模式。

```yaml
mcpServers:
  - name: orsus-review
    command: /absolute/path/to/python3
    args: ["-I", "-B", "/absolute/path/to/editors/mcp_stdio.py", "--cli", "/absolute/path/to/orsus", "--client", "Continue"]
```

请客户端调用 `ask_orsus` 并提供问题和可选的代码片段。在本地对话框检查实际内容，修改或删除敏感信息后再点击 **Send**。适配器仅转发确认过的文本，回答会返回给发起调用的智能体。点击 **Cancel** 或无法打开对话框时不会启动命令行工具。问题上限为 4,096 个字符，上下文上限为 32,768 个字符。适配器逐条处理请求。客户端取消或超时时，请自行关闭确认对话框。经批准的命令行调用最长运行 120 秒。

## Aider

通过 [Aider 的 /run 命令](https://aider.chat/docs/usage/commands.html)执行下列固定命令。在空白的本地对话框输入问题，只粘贴需要分享的代码，核对后点击 **Send**。可以在 Aider 中选择是否将结果加入对话。请勿将代码和问题写进 shell 命令。

```text
/run "/absolute/path/to/python3" -I -B "/absolute/path/to/editors/editor.py" --aider --cli "/absolute/path/to/orsus"
```

## 本地检查

在本目录运行 `python3 -B -m unittest test_editor`、`nvim --headless -u NONE -i NONE -n -S test_selection.vim` 和 `node --test vscode/test.mjs`。这些检查覆盖适配器和选区处理，不会向模型发送实际问题。

安装仓库依赖并构建命令行工具后，可用 `python3 -B smoke.py` 在临时主目录中通过本地模型模拟服务检查 MCP SDK 客户端、Aider 入口和编辑器标准输入适配器。
