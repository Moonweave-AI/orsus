"""Interactive external tool for JetBrains and Neovim. Only Send starts Orsus."""

import argparse
import json
from pathlib import Path
import subprocess
import sys
import tempfile


def selection(path, start_line, start_column, end_line, end_column):
    """Read a saved UTF-8 selection with one-based, end-exclusive UTF-16 columns."""
    text = Path(path).read_text(encoding="utf-8-sig")
    lines = text.split("\n")
    if not 1 <= start_line <= end_line <= len(lines):
        raise ValueError("Save the document and select one contiguous range.")

    def offset(row, column):
        encoded = row.encode("utf-16-le")
        pos = 2 * (column - 1)
        if not 0 <= pos <= len(encoded):
            raise ValueError("The selection is outside the saved document.")
        return len(encoded[:pos].decode("utf-16-le"))

    first = offset(lines[start_line - 1], start_column)
    last = offset(lines[end_line - 1], end_column)
    chosen = lines[start_line - 1:end_line]
    chosen[-1] = chosen[-1][:last]
    chosen[0] = chosen[0][first:]
    result = "\n".join(chosen)
    if not result:
        raise ValueError("Select code before invoking this command.")
    return result


def confirm(editor, source, executable, query_text='', *, return_answer=False):
    """Return only text reviewed in the dialog. Closing or cancelling sends nothing."""
    import tkinter as tk
    from tkinter.scrolledtext import ScrolledText
    dialog = tk.Tk()
    dialog.title("Ask Orsus · " + editor)
    tk.Label(dialog, text="Question or experiment").pack(anchor="w")
    question = ScrolledText(dialog, width=78, height=4)
    question.insert("1.0", query_text)
    question.pack(fill="both")
    tk.Label(dialog, text="Review or remove the code before sending").pack(anchor="w")
    code = ScrolledText(dialog, width=78, height=14)
    code.insert("1.0", source)
    code.pack(fill="both", expand=True)
    tk.Label(dialog, text=executable + " · The headless profile can use tools and retain sessions.").pack()
    if return_answer:
        tk.Label(dialog, text="The answer will be returned to the requesting agent.").pack()
    request = None

    def send():
        nonlocal request
        query = question.get("1.0", "end-1c").strip()
        if query:
            request = {"editor": editor, "question": query, "selection": code.get("1.0", "end-1c")}
            dialog.destroy()
        else:
            question.focus_set()

    tk.Button(dialog, text="Cancel", command=dialog.destroy).pack(side="left")
    tk.Button(dialog, text="Send", command=send).pack(side="right")
    question.focus_set()
    dialog.mainloop()
    return request


def ask(executable, editor, source, review=confirm, *, capture=False):
    """Run the approved task through the installed headless profile on stdin."""
    if executable != "orsus" and not Path(executable).is_absolute():
        raise ValueError("Use an absolute path to the installed Orsus executable.")
    request = review(editor, source, executable)
    if request is None:
        return
    prompt = "Answer directly. Do not edit files or run commands. Show proposed edits as a unified diff.\n"
    with tempfile.TemporaryDirectory(prefix="orsus-editor-") as cwd:
        result = subprocess.run(
            [executable, "--profile", "headless", "-"], check=True, cwd=cwd,
            input=(prompt + json.dumps(request, ensure_ascii=False)).encode("utf-8"),
            capture_output=capture, timeout=120 if capture else None,
        )
        if capture:
            return result.stdout.decode("utf-8")


def main():
    """Read JetBrains selection coordinates or a Neovim selection on stdin."""
    parser = argparse.ArgumentParser()
    parser.add_argument("--cli", default="orsus")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--aider", action="store_true")
    source.add_argument("--neovim", action="store_true")
    source.add_argument("--jetbrains", nargs=5, metavar=("FILE", "START_LINE", "START_COL", "END_LINE", "END_COL"))
    args = parser.parse_args()
    text = ""
    if args.neovim:
        text = sys.stdin.buffer.read().decode("utf-8")
    elif args.jetbrains:
        path, *coords = args.jetbrains
        text = selection(path, *map(int, coords))
    editor = "Neovim" if args.neovim else "Aider" if args.aider else "JetBrains"
    ask(args.cli, editor, text)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError, ImportError) as error:
        sys.exit("Orsus: " + str(error))
