# 本地框架导出文件

[English](README.md) | 中文

选定一个已有文件，将格式名和路径传给随附脚本。例如，可向技能脚本传入 `["pytorch", "logs/step.json"]`。脚本使用 Python 3.9 或更高版本，只读取数据，不加载框架。以下各格式单个文件上限为 4 MiB。下方官方链接说明各项目如何生成这些文件。不要为了获取文件而启动训练、评测或仿真任务。

## 智能体文件

- **haystack** 读取 [Pipeline.to_dict](https://github.com/deepset-ai/haystack/blob/main/haystack/core/pipeline/base.py) 导出的 JSON。按名称索引组件，检查每条连线收发端口引用的组件是否存在。有环路可能是刻意设计。此检查无法确定端口类型是否兼容。
- **dspy** 读取通过 `save_program=False` 保存的 JSON [模块状态](https://github.com/stanfordnlp/dspy/blob/main/dspy/primitives/base_module.py)。要求文件含依赖版本元数据，统计[预测器状态](https://github.com/stanfordnlp/dspy/blob/main/dspy/predict/predict.py)中的签名字段、示例和可选语言模型配置。输出不含示例内容、提示词或模型设置。不支持 pickle 程序文件。
- **smolagents** 读取完整运行结束后可序列化为 JSON 的 [RunResult.dict()](https://github.com/huggingface/smolagents/blob/main/src/smolagents/agents.py)。检查[耗时和 token 统计](https://github.com/huggingface/smolagents/blob/main/src/smolagents/monitoring.py)。缺失的 token 用量保留为空值。记录总数包括非动作步骤，运行状态取自框架自身的报告。

## 性能分析和启动配置

- **pytorch** 读取通过 `export_chrome_trace` 导出的未压缩 [Kineto Chrome 跟踪 JSON](https://github.com/pytorch/kineto/blob/main/libkineto/src/output_json.cpp)。只统计[CPU 算子、内核、GPU 复制、GPU 内存填充和 CUDA 运行时](https://github.com/pytorch/kineto/blob/main/libkineto/include/ActivityType.h)这几类完整事件。覆盖时长合并同一类别内各线程和设备的重叠区间。跨类别相加可能重复计算耗时。
- **accelerate** 读取本机 [ClusterConfig.to_json_file](https://github.com/huggingface/accelerate/blob/main/src/accelerate/commands/config/config_args.py) 导出文件中的机器数、本机序号、进程数、分布式策略、CPU 标记和精度。每机进程数按均分推算。无法均分或进程数为待定值 −1 时，该字段保留为空值。
- **deepspeed** 读取 [DeepSpeed 配置](https://www.deepspeed.ai/docs/config-json/)，要求 `zero_optimization.stage` 在 0 到 3 之间。全局批量除以每个 GPU 的微批量和梯度累积步数，得到推算的数据并行度。缺少参数或使用自动值时结果未知。无法整除时拒绝该配置。此值不能代表实际运行的设备数。

## 评测文件

- **opencompass** 读取以 `dataset,version,metric,mode` 开头的[默认汇总 CSV](https://github.com/open-compass/opencompass/blob/main/opencompass/summarizers/default.py)。每行按模型列顺序保留原始分数和单位。短横线表示缺失，数字零计为观测值。请提供最多含 64 个分数单元格的子集。各版本或模式单独列出。
- **evalscope** 读取含数据集名称和各指标样本数的[报告 JSON](https://github.com/modelscope/evalscope/blob/main/evalscope/report/report.py)。版本 1 使用指标名称。版本 2 从[指标标识](https://github.com/modelscope/evalscope/blob/main/evalscope/api/metric/semantics.py)保留名称和聚合方式，只统计维度数量，不显示维度值。比较分数前应核对原始维度。若有执行计数，它描述整次运行。不要把各指标的分母相加。
- **livebench** 读取 [v1 标准答案评判 JSON Lines](https://github.com/LiveBench/LiveBench/blob/main/v1/livebench/gen_ground_truth_judgment.py)。若模型、类别、任务、问题和轮次组合重复，则拒绝该文件。排除[未评分的 −1 记录](https://github.com/LiveBench/LiveBench/blob/main/v1/livebench/show_livebench_result.py)，其余分数保留原始的 0–1 量纲。分组均值只涵盖文件内的评判记录，不计算排行榜得分。

## 机器人

**isaaclab** 读取[环境配置字典](https://github.com/isaac-sim/IsaacLab/blob/main/source/isaaclab/isaaclab/utils/configclass.py)导出的 JSON，需包含 `scene.num_envs`、`sim.dt`、`decimation` 和 `episode_length_s`。控制周期等于[每次控制对应的物理步数](https://github.com/isaac-sim/IsaacLab/blob/main/source/isaaclab/isaaclab/envs/manager_based_env_cfg.py)乘以物理时间步长。[基于管理器的强化学习环境回合上限](https://github.com/isaac-sim/IsaacLab/blob/main/source/isaaclab/isaaclab/envs/manager_based_rl_env.py)按策略步数向上取整。两种上限均按单个环境计算，提前终止会缩短实际轨迹。
