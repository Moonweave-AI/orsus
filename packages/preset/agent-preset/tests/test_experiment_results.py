"""Offline format fixtures. No producer, simulator, hardware or network access is needed."""
import importlib.util
import io
import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
import wave


SCRIPT = Path(__file__).resolve().parents[1] / "skills/experiment-results/scripts/summarize.py"
SPEC = importlib.util.spec_from_file_location("experiment_results", SCRIPT)
reader = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(reader)


class ArtifactTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.file = Path(folder.name) / "example"

    def read(self, kind, artifact):
        if isinstance(artifact, bytes):
            self.file.write_bytes(artifact)
        else:
            self.file.write_text(artifact if isinstance(artifact, str) else json.dumps(artifact))
        before = self.file.read_bytes()
        result = reader.summarize(kind, self.file)
        self.assertEqual(self.file.read_bytes(), before)
        self.assertNotIn("private-content", result)
        self.assertEqual(result, reader.summarize(kind, self.file))
        self.assertLessEqual(len(result), reader.MAX_OUTPUT)
        return json.loads(result)["summary"]

    def test_agent_counts_omit_content(self):
        roles = self.read("messages", {"messages": [{"type": "human", "content": "private-content"},
                                                    {"source": "designer"}, {"role": "assistant"}]})
        self.assertEqual(roles["roles"], dict(user=1, assistant=1, other=1, system=0, tool=0))
        self.assertEqual(self.read("crew", {"tasks_output": [{"raw": "private-content"}, {"raw": ""}]}),
                         dict(task_outputs=2, nonempty_outputs=1))
        messages = [{"kind": "response", "parts": ["private-content"]}, {"kind": "request", "parts": []}]
        self.assertEqual(self.read("pydantic-ai", messages)["parts"], 1)
        span = {"startTimeUnixNano": "1000000000", "endTimeUnixNano": "1001500000",
                "status": {"code": 2}, "attributes": ["private-content"]}
        line = json.dumps({"resourceSpans": [{"scopeSpans": [{"spans": [span]}]}]})
        report = self.read("otlp", line + "\n" + line)
        self.assertEqual(report["error_spans"], 2)
        self.assertEqual(report["span_ms"]["minimum"], 1.5)

    def test_run_metrics_preserve_order_and_missing_values(self):
        data = "step,loss,notes\n0,4,private-content\n1,,old\n2,3,new\n"
        summary = self.read("csv", data)
        self.assertEqual(summary["rows"], 3)
        self.assertEqual(summary["numeric_columns"]["loss"],
                         dict(observations=2, first=4, last=3, minimum=3, maximum=4))
        self.assertEqual(self.read("tensorboard", [[1000, 2, 10], [1001, 1, 14]])["last_step"], 1)
        cells = [{"cell_type": "code", "source": "private-content", "execution_count": 2,
                  "outputs": [{"output_type": "error", "traceback": "private-content"}]}]
        self.assertEqual(self.read("notebook", dict(nbformat=4, cells=cells))["error_outputs"], 1)

    def test_evaluation_uses_recorded_denominators(self):
        lm = {"results": {"a": {"acc,none": 0.7, "alias": "private-content"}},
              "n-samples": {"a": {"effective": 10}}}
        self.assertEqual(self.read("lm-eval", lm), {"metrics": [["a", "acc,none", 0.7]], "samples": {"a": 10}})
        inspect = {"total_samples": 20, "completed_samples": 15,
                   "scores": [{"name": "test", "metrics": {"accuracy": {"value": 0.4}}}]}
        self.assertEqual(self.read("inspect", {"results": inspect})["completed"], 15)
        swe = dict(total_instances=20, submitted_instances=17, resolved_instances=8, error_instances=2)
        self.assertEqual(self.read("swe-bench", swe)["unsubmitted"], 3)

    def test_media(self):
        index = {"_class_name": "SomePipeline", "unet": ["diffusers", "UNet"], "optional": [None, None]}
        self.assertEqual(self.read("diffusers", index)["declared_components"], ["unet"])
        whisper = {"segments": [{"start": 0, "end": 2.5, "text": "private-content"}]}
        self.assertEqual(self.read("whisper", whisper), dict(segments=1, last_end_seconds=2.5))
        data = io.BytesIO()
        with wave.open(data, "wb") as stream:
            stream.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
            stream.writeframes(b"\0" * 320)
        self.assertEqual(self.read("wav", data.getvalue()), dict(channels=1, sample_rate=16000, frames=160))

    def test_only_header_is_required(self):
        header = json.dumps({"private-content": {"dtype": "F32", "shape": [1], "data_offsets": [0, 4]}}).encode()
        payload = struct.pack("<Q", len(header)) + header + bytes(4)
        self.assertEqual(self.read("safetensors", payload)["dtype_counts"], {"F32": 1})
        with self.assertRaises(ValueError):
            self.read("safetensors", payload[:-1])
        ply = "ply\nformat binary_little_endian 1.0\nelement vertex 456\nelement face 3\nend_header\n"
        self.assertEqual(self.read("ply", ply)["declared_elements"], dict(vertex=456, face=3))

    def test_rerun_skips_frame_payloads_and_rejects_truncation(self):
        header = struct.pack("<4s4sBBH", b"RRF2", bytes([0, 27, 0, 0]), 1, 2, 0)
        payload = b"private-content"
        frame = struct.pack("<QQ", 2, len(payload)) + payload
        result = self.read("rrd", header + 2 * frame + struct.pack("<QQ", 0, 0) + b"footer")
        self.assertEqual(result["first_stream_frames"]["arrow"], 2)
        self.assertEqual(result["uninspected_bytes_after_end_header"], 6)
        with self.assertRaises(ValueError):
            self.read("rrd", header + frame[:-1])

    def test_robotics_without_loading_references(self):
        mjcf = '<mujoco><include file="missing.xml"/><worldbody><body><joint/></body></worldbody></mujoco>'
        summary = self.read("mjcf", mjcf)
        self.assertEqual(summary["includes_not_loaded"], 1)
        self.assertEqual(summary["declared_worldbody"]["joint"], 1)
        robot = dict(fps=30, total_frames=700, total_episodes=20, features={"private-content": {}})
        self.assertEqual(self.read("lerobot", robot)["episodes"], 20)
        yaml = ("rosbag2_bagfile_information:\n  version: 9\n  duration:\n    nanoseconds: 1234\n"
                "  message_count: 45\n  topics_with_message_count:\n    - message_count: 2\n")
        self.assertEqual(self.read("rosbag2", yaml), dict(version=9, duration_ns=1234, messages=45))

    def test_invalid_artifacts_fail_closed(self):
        for kind, bad in [
            ("notebook", '{"nbformat":4,"cells":[],"cells":[]}'),
            ("csv", "loss\nNaN"), ("csv", "loss\n1\n" + "0\n" * reader.MAX_ROWS),
            ("swe-bench", dict(total_instances=4, submitted_instances=1, resolved_instances=2)),
            ("whisper", {"segments": [{"start": 10, "end": 5}]}),
            ("mjcf", '<!DOCTYPE foo><mujoco><worldbody/></mujoco>'),
            ("csv", b"a" * (reader.MAX_INPUT + 1)), ("safetensors", b"\xff" * 8),
            ("inspect", {"results": {"scores": [], "total_samples": 3, "completed_samples": 0}}),
        ]:
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                self.read(kind, bad)

    def test_cli_reports_an_explicit_local_result_without_side_effects(self):
        self.file.write_text("step,loss\n0,0.5\n1,0.25\n")
        proc = subprocess.run([sys.executable, "-I", "-B", SCRIPT, "csv", self.file],
                              capture_output=True, timeout=5, check=True, cwd=self.file.parent)
        self.assertEqual(json.loads(proc.stdout)["summary"]["numeric_columns"]["loss"]["last"], 0.25)
        self.assertEqual(list(self.file.parent.iterdir()), [self.file])
        with self.assertRaises(ValueError):
            reader.summarize("csv", self.file.parent)

    def test_cli_rejects_binary_project_without_echoing_contents(self):
        self.file.write_bytes(b"\x80\x04private-content")
        proc = subprocess.run([sys.executable, "-I", "-B", SCRIPT, "notebook", self.file],
                              capture_output=True, timeout=5, check=False)
        self.assertNotEqual(proc.returncode, 0)
        self.assertNotIn(b"private-content", proc.stderr)
        self.assertNotIn(b"Traceback", proc.stderr)
        self.assertEqual(proc.stdout, b"")


if __name__ == "__main__":
    unittest.main()
