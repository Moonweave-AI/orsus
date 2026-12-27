# Local framework exports

English | [中文](README.zh.md)

Choose one existing file and pass its format and path to the bundled helper. For example, use `["pytorch", "logs/step.json"]` with the skill script. The helper reads inert data with Python 3.9+ and does not load a framework. The following formats accept up to 4 MiB per file. The upstream links describe how the producers write these files. Do not start a training, evaluation or simulation job to obtain a file.

## Agent artifacts

- **haystack** reads [Pipeline.to_dict](https://github.com/deepset-ai/haystack/blob/main/haystack/core/pipeline/base.py) as JSON. It indexes components by name and validates both component references on every sender and receiver socket. A cycle may represent an intentional loop. This check cannot establish socket type compatibility.
- **dspy** reads JSON [module state](https://github.com/stanfordnlp/dspy/blob/main/dspy/primitives/base_module.py) written with `save_program=False`. It requires dependency metadata and counts [predictor states](https://github.com/stanfordnlp/dspy/blob/main/dspy/predict/predict.py) with signatures, demonstrations and optional language model settings. It omits examples, prompts and model settings from the output. Pickled programs are unsupported.
- **smolagents** reads a JSON-serializable [RunResult.dict()](https://github.com/huggingface/smolagents/blob/main/src/smolagents/agents.py) from a completed full-result run. It checks [timing and token accounting](https://github.com/huggingface/smolagents/blob/main/src/smolagents/monitoring.py). Missing token usage remains null. The record count includes non-action steps. The run state is the producer's own status.

## Profiling and launch configuration

- **pytorch** reads uncompressed [Kineto Chrome trace JSON](https://github.com/pytorch/kineto/blob/main/libkineto/src/output_json.cpp) from `export_chrome_trace`. Only complete events in the [CPU operator, kernel, GPU copy, GPU memset and CUDA runtime categories](https://github.com/pytorch/kineto/blob/main/libkineto/include/ActivityType.h) contribute. Covered time merges overlapping spans within a category across threads and devices. Adding categories can double count elapsed time.
- **accelerate** reads a local [ClusterConfig.to_json_file](https://github.com/huggingface/accelerate/blob/main/src/accelerate/commands/config/config_args.py) export with machine count, rank, process count, distributed strategy, CPU flag and precision. The equal split is hypothetical. It remains null for uneven counts or a deferred process count of −1.
- **deepspeed** reads a [DeepSpeed configuration](https://www.deepspeed.ai/docs/config-json/) with `zero_optimization.stage` from 0 to 3. Global batch divided by the per-GPU microbatch and accumulation steps gives the implied data-parallel degree. Missing or automatic factors leave it unknown. An inconsistent nonintegral result is rejected. This does not measure active devices.

## Evaluation artifacts

- **opencompass** reads the [default summary CSV](https://github.com/open-compass/opencompass/blob/main/opencompass/summarizers/default.py) beginning with `dataset,version,metric,mode`. Each row retains its ordered model scores in the exported units. A dash is missing and a numeric zero is observed. Supply a subset with at most 64 score cells. Rows with different versions or modes remain distinct.
- **evalscope** reads a [report JSON](https://github.com/modelscope/evalscope/blob/main/evalscope/report/report.py) with dataset name and per-metric counts. Version 1 uses metric names. Version 2 retains the name and aggregation from each [metric identity](https://github.com/modelscope/evalscope/blob/main/evalscope/api/metric/semantics.py) and counts its dimensions without disclosing their values. Check dimensions in the source before comparing scores. Execution counts, when present, describe the overall run. Never sum metric denominators.
- **livebench** reads [v1 ground-truth judgment JSON Lines](https://github.com/LiveBench/LiveBench/blob/main/v1/livebench/gen_ground_truth_judgment.py). It rejects duplicate model, category, task, question and turn combinations. It excludes [unscored −1 rows](https://github.com/LiveBench/LiveBench/blob/main/v1/livebench/show_livebench_result.py) and keeps remaining scores on their original 0–1 scale. Group means cover supplied judgments only. No leaderboard score is computed.

## Robotics

**isaaclab** reads a JSON export of the [environment configuration dictionary](https://github.com/isaac-sim/IsaacLab/blob/main/source/isaaclab/isaaclab/utils/configclass.py) with `scene.num_envs`, `sim.dt`, `decimation` and `episode_length_s`. The control interval equals the [decimation](https://github.com/isaac-sim/IsaacLab/blob/main/source/isaaclab/isaaclab/envs/manager_based_env_cfg.py) times the physics interval. The [manager-based RL episode limit](https://github.com/isaac-sim/IsaacLab/blob/main/source/isaaclab/isaaclab/envs/manager_based_rl_env.py) rounds the policy step count up. Both reported horizons are per environment. Early termination can shorten a rollout.
