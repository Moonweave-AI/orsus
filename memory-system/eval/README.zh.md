# Orsus 记忆评估

[English](README.md) | 中文

## 摘要

[评估程序](runner/eval_runner.py)对相互隔离的记忆实验条件下的因果问答进行评分。[验证集 manifest（元数据清单）](datasets/v2_val_splits_manifest.json)通过簇 ID、问题 ID、源文件摘要和问题文本摘要固定六个验证样本。

## 目录

- [验证](#validation-run)
- [冻结运行](#frozen-run-options)

<a id="validation-run"></a>

## 验证

V8 公开验证遵循[绑定六个套件的协议](v8-validation-protocol.md)，并使用[以回执为依据的覆盖报告](runner/v8_validation_report.py)。每个套件中，Full 及其两个原生读取对照组共用一个登记的运行 ID，各独立对照组使用各自的运行 ID。V8 选项在读取模型或裁判模型运行前校验研究和可执行文件的摘要。

选择 `--split val --allow-unfrozen-pilot`，并使用唯一的 `--run-id`。评估程序先校验 manifest 指定的完整样本，再应用可选的 `--max-items` 和 `--max-contexts` 上限。公开基准的多个划分共用源文件。验证只解码允许列表中的 JSON 记录，并且只把允许列表中的 Parquet 问题值和答案值转换成 Python 对象。

<a id="frozen-run-options"></a>

## 冻结运行

V8 留出集评估使用[只允许启动一次的 V8 发布驱动程序](v8-frozen-release.md)。它将最终运行时绑定到已完成的公开验证，并在读取最终输入之前独占领取该发布评估。

留出集运行要求指定 `--split held_out_test` 和包含全部待运行条件的 `--plan-freeze`。[冻结工具](freeze_plan.py)将条件 ID 和计划摘要一并写入。若运行尚未完成且设置匹配，可以使用 `--resume`。评估程序保留已完成的报告。
