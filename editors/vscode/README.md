# Orsus for VS Code

English | [中文](README.zh.md)

Use **Orsus: Ask Without Code** in the Command Palette to ask a question. To include code, select one range, right-click it and choose **Orsus: Ask About Selection** or **Orsus: Preview a Change to Selection**. Review the prompt before choosing **Send**. The Orsus output channel shows each response with a timestamp. The change command opens a diff between two untitled buffers. Copy any wanted edits into your file yourself.

## Setup

1. Install the Orsus CLI and configure its headless profile on the extension host. Verify it with `orsus --profile headless --help`. The executable must be on PATH or configured in the machine setting `orsus.executable` with its absolute path. Use a native executable on Windows. Shell wrappers such as .cmd are unsupported.
2. From this directory run `code --extensionDevelopmentPath="$PWD"` and open a trusted folder. Alternatively, package with `vsce package --no-dependencies --allow-missing-repository --no-rewrite-relative-links` and install the resulting VSIX with **Extensions: Install from VSIX**.
3. Run `node --test test.mjs` for local adapter and subprocess checks. They require no model or account.

## Data and execution

Each submission starts `orsus --profile headless -` in a temporary working directory and sends the approved task through stdin. Selection commands include only the captured text, file basename, language and starting line with your question. The extension sends no other source files and writes no project files. The temporary directory is removed after execution. It does not sandbox the CLI. The profile can access tools, use configured services and retain Sessions subject to its own permissions. Review sensitive selections before sending. Cancel from the progress notification to stop the CLI. Output is limited to 4 MiB per stream.

This extension runs the headless profile on the workspace host. It does not attach to a Desktop Space or a resident agent.
