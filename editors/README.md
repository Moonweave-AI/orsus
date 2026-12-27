# Orsus editor tools

English | [中文](README.zh.md)

Ask a question, discuss experiment results or request a proposed diff. Install Orsus on the editor host and check `orsus --profile headless --help`. The tools send the reviewed text over stdin to `orsus --profile headless -` in a temporary directory. They never apply a diff. The CLI uses its own profile, tools, permissions and session storage. Its working directory does not isolate it from other files. Use a trusted installation and inspect the preview for secrets. Cancelling the dialog sends nothing.

## VS Code

Follow the [extension instructions](vscode/README.md). Use **Orsus: Ask Without Code**, **Orsus: Ask About Selection** or **Orsus: Preview a Change to Selection**. Review the output channel and compare proposed edits in untitled buffers.

## JetBrains

Use a local Python 3.9+ interpreter with Tk and a graphical desktop. In **Settings → Tools → External Tools**, add a [local external tool](https://www.jetbrains.com/help/idea/configuring-third-party-tools.html) with the following settings. Replace the example absolute paths. Leave the [selection macros](https://www.jetbrains.com/help/idea/built-in-macros.html) intact.

- Name — `Ask Orsus`
- Program — `/absolute/path/to/python3`
- Working directory — `/absolute/path/to/editors`
- Arguments — `-I "/absolute/path/to/editors/editor.py" --cli "/absolute/path/to/orsus" --jetbrains "$FilePath$" $SelectionStartLine$ $SelectionStartColumn$ $SelectionEndLine$ $SelectionEndColumn$`
- Enable the output console.

Save the UTF-8 file, make one contiguous selection, then choose **Tools → External Tools → Ask Orsus**. The adapter reads the saved file using [one-based IDE coordinates](https://github.com/JetBrains/intellij-community/blob/master/platform/macro/src/com/intellij/ide/macro/EditorMacro.java). The review dialog lets you correct or remove the selection and enter a question. Choose **Send** to see the response in the console. For a second command without code, omit `--jetbrains` and all the following arguments.

## Neovim

Use Neovim 0.11+ with a graphical desktop, Python 3.9+ and Tk on the same host. Keep `orsus.vim` beside `editor.py`. Add the following to `init.vim` after replacing the paths. The mapping uses [getregion and jobstart](https://github.com/neovim/neovim/blob/v0.11.4/runtime/doc/vimfn.txt) to send the selected buffer text to the local confirmation dialog.

```vim
let g:orsus_python = '/absolute/path/to/python3'
let g:orsus_executable = '/absolute/path/to/orsus'
execute 'source ' . fnameescape('/absolute/path/to/editors/orsus.vim')
xmap <leader>oa <Plug>(OrsusSelection)
```

Use `:OrsusAsk` without code or press `<leader>oa` in Visual mode. Edit the preview and question, then choose **Send**. Output appears in a scratch split. No source file is modified.

## Cursor, Cline and Continue

The local [MCP stdio](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) adapter exposes one tool, `ask_orsus`. Use a graphical desktop with Python 3.9+, Tk and an installed Orsus CLI. Keep `mcp_stdio.py` beside `editor.py`. Substitute absolute paths below, retain existing servers, and leave automatic approval off. The bridge does not need keys in client configuration. The installed headless profile must already have a working model.

For [Cursor](https://cursor.com/guides/coding-agent-mcp), merge this entry into `.cursor/mcp.json` in a trusted project. For [Cline](https://docs.cline.bot/mcp/mcp-overview), use **MCP Servers → Configure → Configure MCP Servers** and change the final argument to `Cline`.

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

For [Continue](https://docs.continue.dev/reference), add this server to the active `config.yaml` and use Agent mode.

```yaml
mcpServers:
  - name: orsus-review
    command: /absolute/path/to/python3
    args: ["-I", "-B", "/absolute/path/to/editors/mcp_stdio.py", "--cli", "/absolute/path/to/orsus", "--client", "Continue"]
```

Ask the client to call `ask_orsus` with your question and an optional excerpt. Check the actual proposed text in the local dialog. Edit or remove anything sensitive before choosing **Send**. Only the reviewed text is forwarded. The answer is returned to the calling agent. Choosing **Cancel** or failing to open the dialog prevents the CLI from starting. The adapter accepts a question up to 4,096 characters and context up to 32,768 characters. It processes one request at a time. Close the review dialog yourself if the client cancels or times out. An approved CLI call can run for up to 120 seconds.

## Aider

Use [Aider’s /run command](https://aider.chat/docs/usage/commands.html) with this fixed command. Type the question and paste only the desired code into the blank local dialog. Review it before choosing **Send**. Aider lets you decide whether to add the output to the chat. Keep code and questions out of the shell command.

```text
/run "/absolute/path/to/python3" -I -B "/absolute/path/to/editors/editor.py" --aider --cli "/absolute/path/to/orsus"
```

## Local checks

From this directory run `python3 -B -m unittest test_editor`, `nvim --headless -u NONE -i NONE -n -S test_selection.vim` and `node --test vscode/test.mjs`. These checks cover the adapters and selection handling without sending a real question.

With repository dependencies installed and a built CLI, run `python3 -B smoke.py` to check the MCP SDK client, Aider entry point and editor stdin adapters with a local model fixture and temporary home directories.
