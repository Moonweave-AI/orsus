"""Exercise the external-tool integration without an account or GUI."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from editor import ask, selection


class EditorTest(unittest.TestCase):
    def test_saved_selection(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "sample file.py"
            path.write_bytes("before\r\n🙂code\r\n中文after".encode("utf-8"))
            self.assertEqual(selection(path, 2, 3, 3, 3), "code\n中文")
            self.assertEqual(selection(path, 3, 1, 3, 3), "中文")
            for invalid in [(2, 2, 2, 5), (1, 1, 1, 1), (0, 1, 2, 1), (1, 1, 4, 1)]:
                with self.assertRaises(ValueError):
                    selection(path, *invalid)

    @patch("editor.subprocess.run")
    def test_closed_dialog(self, run):
        ask("orsus", "JetBrains", "before", lambda *_: None)
        run.assert_not_called()

    @patch("editor.subprocess.run")
    def test_only_reviewed_text(self, run):
        ask("orsus", "Neovim", "removed", lambda *_: {"selection": "试验", "question": "compare"})
        self.assertEqual(run.call_args.args[0], ["orsus", "--profile", "headless", "-"])
        task = run.call_args.kwargs["input"].decode("utf-8")
        self.assertIn("试验", task)
        self.assertNotIn("removed", task)
        self.assertFalse(Path(run.call_args.kwargs["cwd"]).exists())


class ReviewedToolTest(unittest.TestCase):
    def rpc(self, fields, review, ready=True):
        import json
        import io
        from mcp_stdio import serve
        methods = [
            {"method": "initialize", "id": 1, "params": {"protocolVersion": "2025-11-25"}},
            {"method": "notifications/initialized"},
            {"method": "tools/list", "id": 2},
        ] if ready else []
        methods.append({"method": "tools/call", "id": 3, "params": {"name": "ask_orsus", "arguments": fields}})
        reader = io.BytesIO("".join(json.dumps({"jsonrpc": "2.0", **row}) + "\n" for row in methods).encode())
        writer = io.StringIO()
        serve("/usr/local/bin/orsus", "Cursor", reader, writer, review)
        results = [json.loads(row) for row in writer.getvalue().splitlines()]
        if ready:
            self.assertEqual(results[0]["result"]["protocolVersion"], "2025-11-25")
            self.assertEqual([tool["name"] for tool in results[1]["result"]["tools"]], ["ask_orsus"])
        return results[-1]

    @patch("editor.subprocess.run")
    def test_explicit_confirmation_and_result(self, run):
        def approve(client, source, exe, question, *, return_answer):
            self.assertEqual((client, source, question, return_answer), ("Cursor", "code", "explain", True))
            return dict(selection="edited", question=question)
        run.return_value.stdout = "回答".encode()
        result = self.rpc({"context": "code", "question": "explain"}, approve)
        self.assertEqual(result["result"]["content"], [{"type": "text", "text": "回答"}])
        self.assertIn(b"edited", run.call_args.kwargs["input"])
        self.assertNotIn(b"code", run.call_args.kwargs["input"])
        self.assertTrue(run.call_args.kwargs["capture_output"])

    @patch("editor.subprocess.run")
    def test_cancel_or_no_display_never_starts_cli(self, run):
        def unavailable(*args, **kwargs):
            raise RuntimeError("no display")
        for confirm in [unavailable, lambda *args, **kwargs: None]:
            self.assertTrue(self.rpc({"question": "ask"}, confirm)["result"]["isError"])
        run.assert_not_called()

    @patch("editor.subprocess.run")
    def test_rejects_preinit_and_unexpected_arguments_before_review(self, run):
        from unittest.mock import Mock
        review = Mock()
        self.assertIn("error", self.rpc({"question": "ask"}, review, False))
        for fields in [{"path": "/tmp/file"}, {"cli": "invalid"}, {"context": "a" * 32769}, {"context": 42}]:
            self.assertTrue(self.rpc({"question": "ask", **fields}, review)["result"]["isError"])
        review.assert_not_called()
        run.assert_not_called()

    @patch("editor.ask")
    @patch("sys.argv", ["editor.py", "--aider", "--cli", "/usr/local/bin/orsus"])
    def test_aider_starts_empty(self, ask_command):
        from editor import main
        main()
        ask_command.assert_called_once_with("/usr/local/bin/orsus", "Aider", "")
