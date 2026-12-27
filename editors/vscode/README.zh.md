# VS Code 版 Orsus

[English](README.md) | 中文

在命令面板运行 **Orsus: Ask Without Code** 直接提问。需要包含代码时，选择一个连续的范围，右键选择 **Orsus: Ask About Selection** 或 **Orsus: Preview a Change to Selection**。检查预览后点击 **Send**。Orsus 输出面板按时间记录每次回答。预览修改时会比较两个未命名缓冲区，可以将需要的修改手动复制回文件。

## 设置

1. 在扩展宿主机安装 Orsus 命令行工具并配置 headless 配置文件。运行 `orsus --profile headless --help` 验证。将可执行文件加入 PATH，或在机器设置 `orsus.executable` 中填写绝对路径。Windows 需使用原生可执行文件，不支持 .cmd 等脚本包装器。
2. 在本目录运行 `code --extensionDevelopmentPath="$PWD"` 并打开受信任的文件夹。也可以通过 `vsce package --no-dependencies --allow-missing-repository --no-rewrite-relative-links` 打包并用 **Extensions: Install from VSIX** 安装生成的 VSIX。
3. 运行 `node --test test.mjs` 检查本地适配器与子进程，无需模型或账号。

## 数据与执行

每次提交都会在临时工作目录中启动 `orsus --profile headless -`，通过标准输入发送已确认的任务。选区命令仅附加选中文本、文件名、语言和起始行。扩展不会发送其他源文件，也不会写入项目文件。执行后删除临时目录。临时目录不提供命令行沙箱。配置文件允许的工具、服务和会话存储仍然可用。发送前请检查敏感内容。可通过进度通知取消命令行任务。每个输出流的上限为 4 MiB。

此扩展在工作区宿主机运行 headless 配置文件，不连接桌面端的空间或常驻智能体。
