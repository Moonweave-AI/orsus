---
kind: upgrade-guide
description: "ptc-runtime-python 插件的 `pythonBin` 不再默认为 `python3`；未设置时解释器来自 uv 托管的 CPython 3.12，找不到则插件加载失败。"
---

# `ptc-runtime-python` 通过 uv 解析解释器

[English](guide.md) | 中文

## 变更

`@moonweaveai/cantilune-experimental-ptc-runtime-python` 以前在未设置 `pythonBin` 时运行 `PATH` 中的 `python3`。现在它没有默认值：解释器是 `uv python find --system --managed-python --no-project --no-config --no-python-downloads 3.12` 报告的 uv 托管 CPython 3.12 路径，绝不使用系统 `python3` 或工作区虚拟环境。`uv` 缺失或未找到托管 CPython 3.12 时，插件在加载时以 `PythonInterpreterUnavailableError` 失败，错误信息指明 `uv python install 3.12`。显式设置的 `pythonBin` 的校验方式不变。

所有未设置 `pythonBin` 就加载该插件的使用者都会受影响，包括依赖 `python3` 的 Host、CI 作业和测试运行。

## 迁移

1. 在每台加载该插件的机器上安装 [uv](https://docs.astral.sh/uv/)。
2. 运行 `uv python install 3.12`。
3. 或者在 `cordis.yml` 中该插件的 `config` 里，把 `pythonBin` 设置为 CPython 3.10 或更新版本的可执行文件。
4. 加载该插件的 CI 作业在测试前运行这两条命令。
5. 运行 `uv python find --system --managed-python --no-project --no-config --no-python-downloads 3.12` 并启动 Host 确认：插件加载时不再出现 `PythonInterpreterUnavailableError`。
