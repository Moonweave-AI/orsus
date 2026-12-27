"""Run each producer-specific reader through its shipped CLI on synthetic, inert artifacts."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "skills/experiment-results/scripts/summarize.py"


class FrameworkArtifactTest(unittest.TestCase):
    def read(self, kind, obj, *, reject=False):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "fixture")
            data = (obj if isinstance(obj, str) else json.dumps(obj)).encode()
            path.write_bytes(data)
            result = subprocess.run([sys.executable, "-I", "-B", SCRIPT, kind, path],
                                    capture_output=True, cwd=folder, timeout=10)
            self.assertEqual(path.read_bytes(), data)
            self.assertEqual(list(path.parent.iterdir()), [path])
            self.assertNotIn(b"hidden-input", result.stdout + result.stderr)
            self.assertNotIn(b"Traceback", result.stderr)
            if reject:
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, b"")
                return
            self.assertEqual(result.returncode, 0, result.stderr)
            output = json.loads(result.stdout)
            self.assertEqual((output["format"], output["bytes"]), (kind, len(data)))
            return output["summary"]

    def test_haystack_cycle_and_missing_component(self):
        component = dict(type="hidden-input", init_parameters={})
        graph = dict(components=dict(a=component, b=component), connections=[
            dict(sender="a.out", receiver="b.in"), dict(sender="b.out", receiver="a.in")])
        self.assertEqual(self.read("haystack", graph),
                         dict(components=2, connections=2, sources=0, sinks=0, has_cycle=True))
        del graph["components"]["a"]
        self.read("haystack", graph, reject=True)

    def test_dspy_predictor_state(self):
        state = dict(metadata=dict(dependency_versions={"dspy": "3"}),
                     predict=dict(signature=dict(instructions="hidden-input", fields=[{}, {}]),
                                  demos=[{"text": "hidden-input"}], lm=None, train=[], traces=[]))
        self.assertEqual(self.read("dspy", state),
                         dict(predictors=1, demonstrations=1, signature_fields=2, with_lm_state=0))
        self.read("dspy", {"metadata": state["metadata"]}, reject=True)

    def test_smolagents_finished_run(self):
        run = dict(state="max_steps_error", output="hidden-input", steps=[{}, {"error": "hidden-input"}],
                   timing=dict(start_time=10, end_time=12.5, duration=2.5),
                   token_usage=dict(input_tokens=21, output_tokens=4, total_tokens=25))
        summary = self.read("smolagents", run)
        self.assertEqual((summary["step_errors"], summary["duration_s"], summary["tokens"]["total_tokens"]),
                         (1, 2.5, 25))
        run["token_usage"]["total_tokens"] = 30
        self.read("smolagents", run, reject=True)

    def test_pytorch_overlapping_kineto_spans(self):
        trace = dict(schemaVersion=1, deviceProperties=[], traceEvents=[
            dict(ph="X", cat="cpu_op", name="hidden-input", ts=7, dur=8),
            dict(ph="X", cat="cpu_op", ts=5, dur=6), dict(ph="M", name="hidden-input")])
        self.assertEqual(self.read("pytorch", trace)["activity"]["cpu_op"],
                         dict(spans=2, summed_us=14, covered_us=10))
        trace["traceEvents"][0]["dur"] = -1
        self.read("pytorch", trace, reject=True)

    def test_accelerate_cluster_topology(self):
        config = dict(compute_environment="LOCAL_MACHINE", distributed_type="MULTI_GPU", mixed_precision="bf16",
                      num_machines=2, machine_rank=1, use_cpu=False, num_processes=8, main_process_ip="hidden-input")
        self.assertEqual(self.read("accelerate", config)["equal_processes_per_machine"], 4)
        self.assertIsNone(self.read("accelerate", dict(config, num_processes=-1))["processes"])
        self.read("accelerate", dict(config, machine_rank=2), reject=True)

    def test_deepspeed_zero_batch_consistency(self):
        config = dict(zero_optimization=dict(stage=3), train_batch_size=128, train_micro_batch_size_per_gpu=2,
                      gradient_accumulation_steps=8)
        self.assertEqual(self.read("deepspeed", config)["implied_data_parallel_degree"], 8)
        self.assertIsNone(self.read("deepspeed", dict(config, train_batch_size="auto"))["implied_data_parallel_degree"])
        self.read("deepspeed", dict(config, train_batch_size=127), reject=True)

    def test_opencompass_matrix_keeps_versions_and_gaps(self):
        matrix = "dataset,version,metric,mode,m1,m2\nsubtask,f168,accuracy,gen,74.21,-\n"
        report = self.read("opencompass", matrix)
        self.assertEqual(report["missing_scores"], 1)
        self.assertEqual(report["results"][0], dict(dataset="subtask", version="f168", metric="accuracy",
                                                     mode="gen", scores=[74.21, None]))
        self.read("opencompass", matrix.replace("version", "seed"), reject=True)

    def test_evalscope_separates_execution_and_metric_counts(self):
        metric = dict(identity=dict(name="accuracy", aggregation="mean", dimensions={}), score=0.5,
                      macro_score=0.6, num=6, num_correct=3)
        report = dict(schema_version=2, dataset_name="test", model_name="hidden-input", metrics=[metric],
                      execution_summary=dict(requested=10, succeeded=8, errored=1))
        summary = self.read("evalscope", report)
        self.assertEqual(summary["execution"]["unaccounted"], 1)
        self.assertEqual(summary["metrics"][0]["samples"], 6)
        self.assertEqual(summary["metrics"][0]["aggregation"], "mean")
        report["execution_summary"]["errored"] = 3
        self.read("evalscope", report, reject=True)

    def test_livebench_judgment_missing_and_duplicate_rows(self):
        def row(i, value):
            return json.dumps(dict(question_id=i, model="m1", task="task", category="math", score=value,
                                   turn=1, answer_id="hidden-input")) + "\n"
        rows = row(1, 0.5) + row(2, -1) + row(3, 1)
        group = self.read("livebench", rows)["groups"][0]
        self.assertEqual((group["judged"], group["unscored"], group["mean_score"]), (2, 1, 0.75))
        self.read("livebench", rows + row(1, 1), reject=True)

    def test_isaaclab_control_step_rounds_up(self):
        cfg = dict(sim=dict(dt=0.005), scene=dict(num_envs=128), decimation=4, episode_length_s=0.101)
        self.assertEqual(self.read("isaaclab", cfg), dict(environments=128, physics_dt_s=0.005, control_dt_s=0.02,
                                                       max_policy_steps=6, max_physics_steps=24))
        self.read("isaaclab", dict(cfg, decimation=0), reject=True)


if __name__ == "__main__":
    unittest.main()
