#!/usr/bin/env python3
"""Mechanical CI gate preventing hardcoding and TypeScript assertion shortcuts in Orsus memory packages.

Enforces coordinator directive #102 across `packages/experimental/memory-*/src` and
`packages/experimental/memory/src` (plus memory-specific decision modules in
`client-ui-knowledge/src`):
  1. NO_NON_CONST_AS_CAST: blocks new non-const TypeScript `as <Type>` casts (excluding `as const`,
     `import ... as ...`, `export ... as ...`, strings, and comments).
  2. NO_NON_NULL_ASSERTION: blocks postfix non-null assertions (`x!.y`, `arr[i]!`, `foo()!`).
  3. NO_LANG_KEYWORD_DECISION_REGEX: blocks language-specific keyword alternation regexes or
     CJK-containing regexes used as runtime decision logic.
  4. NO_BENCHMARK_STRING_IN_SRC: blocks hardcoded benchmark/dataset identifiers in production `src/`.
  5. NO_V3_LEGACY_SEMANTIC_GATE_OR_LOCAL_ONLY (in `packages/experimental/memory-pipeline/src/`):
     blocks degraded `local_only` fallback branches, arithmetic `WritePolicy` salience gates,
     and fighting layer-quota/threshold knobs retired under Orsus Memory v3 (#241/#246).

Uses `memory-system/scripts/no_hardcoding_allowlist.json` as a ratcheted legacy baseline:
any new violation in an existing or newly created file fails the gate immediately (exit 1).
"""

from __future__ import annotations

import argparse
import json
import pathlib
import re
import sys
from collections import defaultdict
from dataclasses import asdict, dataclass
from typing import Any

SCAN_GLOBS = (
    "packages/experimental/memory-math/src",
    "packages/experimental/memory-embedded/src",
    "packages/experimental/memory-pg/src",
    "packages/experimental/memory-models/src",
    "packages/experimental/memory-pipeline/src",
    "packages/experimental/memory/src",
)

EXTRA_FILES = (
    "packages/experimental/client-ui-knowledge/src/text-sanitize.ts",
    "packages/experimental/client-ui-knowledge/src/client/memory/components/MemoryList.tsx",
)

BENCHMARK_TOKEN_RE = re.compile(
    r"\b(?:LoCoMo|LongMemEval|MemoryAgentBench|zh_heldout|CH24-E2E|LC-06-NEG|tok_test_)\b",
    re.IGNORECASE,
)

# Structural/protocol alternations that are NOT natural-language keyword heuristics
STRUCTURAL_REGEX_ALLOW_RE = re.compile(
    r"(?:^(?:user|project|session|team|agent_private|environment)|"
    r"^(?:http|https|orsus|cantilune)|"
    r"^(?:darwin|linux|win32)|"
    r"\\r\\n|\\n)",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class Violation:
    file: str
    line: int
    rule: str
    snippet: str


def _scan_ts_tokens(source: str) -> tuple[list[tuple[int, str]], list[tuple[int, str]], list[tuple[int, str]]]:
    """Lex TypeScript source into (code_chunks_by_line, regex_literals, string_literals).

    Properly skips line comments, block comments, single/double quoted strings, and
    template literal raw bodies while preserving `${...}` template expressions.
    """
    n = len(source)
    i = 0
    line = 1
    code_by_line: dict[int, list[str]] = defaultdict(list)
    regex_literals: list[tuple[int, str]] = []
    string_literals: list[tuple[int, str]] = []

    # Track last non-whitespace code char/word to disambiguate regex `/` from division `/`
    last_sig_token = ""
    template_brace_depth: list[int] = []

    def emit_code(ln: int, ch: str) -> None:
        code_by_line[ln].append(ch)

    def can_start_regex(prev: str) -> bool:
        if not prev:
            return True
        if prev in (
            "(", "[", "{", ",", ";", ":", "=", "!", "&", "|", "?", "+", "-", "*", "%", "^", "~", "<", ">",
            "return", "case", "throw", "in", "of", "typeof", "void", "delete", "new", "yield", "await",
        ):
            return True
        return False

    while i < n:
        ch = source[i]
        nxt = source[i + 1] if i + 1 < n else ""

        # Line comment
        if ch == "/" and nxt == "/":
            i += 2
            while i < n and source[i] != "\n":
                i += 1
            continue

        # Block comment
        if ch == "/" and nxt == "*":
            i += 2
            while i < n:
                if source[i] == "\n":
                    line += 1
                    i += 1
                elif source[i] == "*" and i + 1 < n and source[i + 1] == "/":
                    i += 2
                    break
                else:
                    i += 1
            continue

        # Single / double quoted strings
        if ch in ("'", '"'):
            quote = ch
            start_ln = line
            buf = [quote]
            i += 1
            while i < n:
                c = source[i]
                buf.append(c)
                if c == "\\":
                    if i + 1 < n:
                        i += 1
                        buf.append(source[i])
                        if source[i] == "\n":
                            line += 1
                elif c == "\n":
                    line += 1
                    i += 1
                    break
                elif c == quote:
                    i += 1
                    break
                i += 1
            string_literals.append((start_ln, "".join(buf)))
            emit_code(start_ln, " __STR__ ")
            last_sig_token = "__STR__"
            continue

        # Template literal start
        if ch == "`":
            start_ln = line
            buf = ["`"]
            i += 1
            while i < n:
                c = source[i]
                if c == "\\":
                    buf.append(c)
                    if i + 1 < n:
                        i += 1
                        buf.append(source[i])
                        if source[i] == "\n":
                            line += 1
                    i += 1
                elif c == "$" and i + 1 < n and source[i + 1] == "{":
                    buf.append("${")
                    string_literals.append((start_ln, "".join(buf)))
                    template_brace_depth.append(1)
                    emit_code(line, " __TPL__ ")
                    last_sig_token = "{"
                    i += 2
                    break
                elif c == "`":
                    buf.append("`")
                    string_literals.append((start_ln, "".join(buf)))
                    emit_code(start_ln, " __TPL__ ")
                    last_sig_token = "__TPL__"
                    i += 1
                    break
                else:
                    if c == "\n":
                        line += 1
                    buf.append(c)
                    i += 1
            continue

        # Closing brace of `${...}` resumes template literal
        if ch == "}" and template_brace_depth:
            template_brace_depth[-1] -= 1
            if template_brace_depth[-1] == 0:
                template_brace_depth.pop()
                start_ln = line
                buf = ["}"]
                i += 1
                while i < n:
                    c = source[i]
                    if c == "\\":
                        buf.append(c)
                        if i + 1 < n:
                            i += 1
                            buf.append(source[i])
                            if source[i] == "\n":
                                line += 1
                        i += 1
                    elif c == "$" and i + 1 < n and source[i + 1] == "{":
                        buf.append("${")
                        string_literals.append((start_ln, "".join(buf)))
                        template_brace_depth.append(1)
                        emit_code(line, " __TPL__ ")
                        last_sig_token = "{"
                        i += 2
                        break
                    elif c == "`":
                        buf.append("`")
                        string_literals.append((start_ln, "".join(buf)))
                        emit_code(start_ln, " __TPL__ ")
                        last_sig_token = "__TPL__"
                        i += 1
                        break
                    else:
                        if c == "\n":
                            line += 1
                        buf.append(c)
                        i += 1
                continue

        if ch == "{" and template_brace_depth:
            template_brace_depth[-1] += 1

        # Regex literal (when `/` cannot be division)
        if ch == "/" and nxt not in ("/", "*") and can_start_regex(last_sig_token):
            start_ln = line
            j = i + 1
            in_class = False
            closed = False
            while j < n:
                c = source[j]
                if c == "\n":
                    break
                if c == "\\":
                    j += 2
                    continue
                if c == "[":
                    in_class = True
                elif c == "]":
                    in_class = False
                elif c == "/" and not in_class:
                    closed = True
                    j += 1
                    while j < n and source[j] in "dgimsuvy":
                        j += 1
                    break
                j += 1
            if closed:
                lit = source[i:j]
                regex_literals.append((start_ln, lit))
                emit_code(start_ln, " __REG__ ")
                last_sig_token = "__REG__"
                i = j
                continue

        if ch == "\n":
            line += 1
            i += 1
            continue

        emit_code(line, ch)
        if ch.isalpha() or ch in ("_", "$"):
            j = i + 1
            while j < n and (source[j].isalnum() or source[j] in ("_", "$")):
                emit_code(line, source[j])
                j += 1
            last_sig_token = source[i:j]
            i = j
            continue
        if not ch.isspace():
            last_sig_token = ch
        i += 1

    code_lines = [(ln, "".join(chars)) for ln, chars in sorted(code_by_line.items())]
    return code_lines, regex_literals, string_literals


RE_AS_NON_CONST = re.compile(r"\bas\s+(?!const\b)[A-Za-z_$][\w$.<>\[\] |&{}(),?:]*")
RE_POSTFIX_NON_NULL = re.compile(r"(?<![=!<>])(?:[A-Za-z0-9_$]|\)|\])!(?=(?:\s*(?:[.\[,;)}\?:]|$)))")
RE_IMPORT_REEXPORT_LINE = re.compile(r"^\s*(?:import\b|export\s+(?:type\s+)?(?:\{|\*))")
RE_CJK = re.compile(r"[\u4e00-\u9fff]")
RE_V3_FORBIDDEN_PIPELINE_CODE = re.compile(
    r"\b(?:scoreWriteSalience|baseline_state_change_signal|propose_fact_threshold|"
    r"encode_episode_threshold|defer_lower_threshold|rerank_layer_quotas|"
    r"slot_satisfied_threshold|expand_source_coverage_floor)\b"
)
RE_V3_FORBIDDEN_LOCAL_ONLY_STR = re.compile(r"^['\"`]local_only['\"`]$")


def _is_language_keyword_decision_regex(pattern_body: str) -> bool:
    """Detect natural-language keyword alternation regexes or CJK regexes used in decision logic."""
    if STRUCTURAL_REGEX_ALLOW_RE.search(pattern_body):
        return False
    if RE_CJK.search(pattern_body):
        return True
    # Count alphabetic word alternatives separated by `|`
    words = re.findall(r"(?:^|[|(?:])([a-zA-Z]{2,}(?:\\s\+?[a-zA-Z]+)?)(?=[|)])", pattern_body)
    if len(words) >= 4:
        # Exclude pure file-extension or platform/MIME lists
        lower_set = {w.lower() for w in words}
        tech_tokens = {
            "http", "https", "json", "yaml", "yml", "txt", "md", "ts", "js", "py", "sql",
            "win32", "darwin", "linux", "x64", "arm64", "mac", "iphone", "ipad", "ipod",
            "utf8", "ascii", "base64", "hex", "get", "post", "put", "delete", "patch",
            "user", "project", "session", "team", "agent_private", "environment",
            "account", "channel", "group", "local", "orsus", "cantilune",
        }
        non_tech = lower_set - tech_tokens
        if len(non_tech) >= 4:
            return True
    return False


def scan_file(repo_root: pathlib.Path, file_path: pathlib.Path) -> list[Violation]:
    rel = str(file_path.relative_to(repo_root))
    raw_text = file_path.read_text(encoding="utf-8")
    raw_lines = raw_text.splitlines()
    code_lines, regex_literals, string_literals = _scan_ts_tokens(raw_text)

    violations: list[Violation] = []
    seen: set[tuple[int, str]] = set()

    def add(ln: int, rule: str) -> None:
        key = (ln, rule)
        if key in seen:
            return
        seen.add(key)
        snippet = raw_lines[ln - 1].strip()[:140] if 1 <= ln <= len(raw_lines) else ""
        violations.append(Violation(file=rel, line=ln, rule=rule, snippet=snippet))

    is_pipeline_src = rel.startswith("packages/experimental/memory-pipeline/src/")

    # Track multi-line import / re-export blocks so `import {\n foo as bar\n}` is never flagged,
    # while `export const x = y as Baz` and single-line `export function ...` ARE checked!
    in_import_export = False
    for ln, code in code_lines:
        stripped = code.strip()
        if RE_IMPORT_REEXPORT_LINE.match(stripped):
            if "{" in stripped and "}" not in stripped:
                in_import_export = True
            continue
        if in_import_export:
            if "}" in stripped:
                in_import_export = False
            continue

        # 1. Non-const `as` casts
        if RE_AS_NON_CONST.search(code):
            add(ln, "NO_NON_CONST_AS_CAST")

        # 2. Postfix non-null assertions `!`
        if RE_POSTFIX_NON_NULL.search(code):
            add(ln, "NO_NON_NULL_ASSERTION")

        # 5a. Retired v2 arithmetic semantic gate identifiers in memory-pipeline/src/ (#241/#246)
        if is_pipeline_src and RE_V3_FORBIDDEN_PIPELINE_CODE.search(code):
            add(ln, "NO_V3_LEGACY_SEMANTIC_GATE_OR_LOCAL_ONLY")

    # 3. Language keyword decision regex literals
    for ln, lit in regex_literals:
        body = lit[1 : lit.rfind("/")] if lit.startswith("/") and lit.rfind("/") > 0 else lit
        if _is_language_keyword_decision_regex(body):
            add(ln, "NO_LANG_KEYWORD_DECISION_REGEX")

    # Also check string arguments passed to `new RegExp(...)` or hardcoded Chinese bracket prefix checks
    for ln, lit in string_literals:
        if BENCHMARK_TOKEN_RE.search(lit):
            add(ln, "NO_BENCHMARK_STRING_IN_SRC")
        # 5b. Retired `local_only` degraded fallback string in memory-pipeline/src/ (#241/#246)
        if is_pipeline_src and RE_V3_FORBIDDEN_LOCAL_ONLY_STR.match(lit.strip()):
            add(ln, "NO_V3_LEGACY_SEMANTIC_GATE_OR_LOCAL_ONLY")
        # Detect `new RegExp` patterns (including multi-line calls) containing CJK or hardcoded Chinese UI bracket decision hints
        raw_line = raw_lines[ln - 1] if 1 <= ln <= len(raw_lines) else ""
        context_window = "\n".join(raw_lines[max(0, ln - 6) : ln])
        if RE_CJK.search(lit):
            if "RegExp(" in context_window or ".startsWith(" in raw_line or "PREFIXED_UUID_PART" in raw_line or "NEGATION" in raw_line:
                add(ln, "NO_LANG_KEYWORD_DECISION_REGEX")

    return violations


def collect_target_files(repo_root: pathlib.Path) -> list[pathlib.Path]:
    files: set[pathlib.Path] = set()
    for rel_dir in SCAN_GLOBS:
        d = repo_root / rel_dir
        if not d.exists():
            continue
        for fp in d.rglob("*.ts*"):
            if fp.name.endswith(".d.ts"):
                continue
            files.add(fp)
    for rel_file in EXTRA_FILES:
        fp = repo_root / rel_file
        if fp.exists():
            files.add(fp)
    return sorted(files)


def run_check(
    repo_root: pathlib.Path,
    allowlist_path: pathlib.Path,
    strict_zero: bool = False,
    update_baseline: bool = False,
) -> tuple[bool, dict[str, Any]]:
    files = collect_target_files(repo_root)
    all_violations: list[Violation] = []
    for fp in files:
        all_violations.extend(scan_file(repo_root, fp))

    counts_by_key: dict[tuple[str, str], list[Violation]] = defaultdict(list)
    for v in all_violations:
        counts_by_key[(v.file, v.rule)].append(v)

    if update_baseline:
        existing_notes: dict[tuple[str, str], dict[str, Any]] = {}
        if allowlist_path.exists():
            old = json.loads(allowlist_path.read_text(encoding="utf-8"))
            for e in old.get("entries", []):
                existing_notes[(e["file"], e["rule"])] = e
        entries = []
        for (rel, rule), items in sorted(counts_by_key.items()):
            prev = existing_notes.get((rel, rule), {})
            owner = prev.get("owner") or _infer_owner(rel)
            entries.append(
                {
                    "file": rel,
                    "rule": rule,
                    "max_count": len(items),
                    "owner": owner,
                    "reason": prev.get(
                        "reason",
                        "Legacy Wave 1/2 occurrence ratcheted for removal during Orsus Memory v2 cleanup (#102).",
                    ),
                }
            )
        payload = {
            "schema_version": "no_hardcoding_allowlist.v1",
            "policy": "Ratchet-only legacy baseline. Zero new violations allowed; entries shrink to 0 as v2 cleanup lands.",
            "total_allowlisted": sum(e["max_count"] for e in entries),
            "entries": entries,
        }
        allowlist_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    allow_map: dict[tuple[str, str], int] = {}
    if not strict_zero and allowlist_path.exists():
        doc = json.loads(allowlist_path.read_text(encoding="utf-8"))
        for e in doc.get("entries", []):
            allow_map[(e["file"], e["rule"])] = int(e["max_count"])

    errors: list[str] = []
    ratchet_savings: list[str] = []

    for (rel, rule), items in sorted(counts_by_key.items()):
        allowed = 0 if strict_zero else allow_map.get((rel, rule), 0)
        if len(items) > allowed:
            excess = len(items) - allowed
            sample = "; ".join(f"L{it.line}: {it.snippet[:80]}" for it in items[:3])
            errors.append(
                f"[{rule}] {rel}: found {len(items)} > allowlisted {allowed} (+{excess} NEW violation(s)) -> {sample}"
            )
        elif len(items) < allowed:
            ratchet_savings.append(f"{rel} [{rule}]: reduced {allowed} -> {len(items)} (update allowlist to lock in!)")

    for (rel, rule), allowed in sorted(allow_map.items()):
        if allowed > 0 and (rel, rule) not in counts_by_key:
            ratchet_savings.append(f"{rel} [{rule}]: reduced {allowed} -> 0 (fully cleaned!)")

    by_rule: dict[str, int] = defaultdict(int)
    for v in all_violations:
        by_rule[v.rule] += 1

    ok = len(errors) == 0
    return ok, {
        "ok": ok,
        "strict_zero": strict_zero,
        "files_scanned": len(files),
        "total_violations": len(all_violations),
        "allowlist_ceiling": sum(allow_map.values()),
        "violations_by_rule": dict(sorted(by_rule.items())),
        "errors": errors,
        "ratchet_savings": ratchet_savings,
    }


def _infer_owner(rel: str) -> str:
    if rel == "packages/experimental/memory-pipeline/src/adapters/pg-storage.ts":
        return "@pg-infra"
    if rel.startswith(("packages/experimental/memory-embedded/", "packages/experimental/memory-pg/")):
        return "@pg-infra"
    if rel.startswith("packages/experimental/memory-pipeline/"):
        return "@pipeline-api-2"
    if rel.startswith("packages/experimental/memory-models/"):
        return "@model-runtime"
    if rel.startswith("packages/experimental/memory-math/"):
        return "@math-kernel"
    if rel.startswith(("packages/experimental/memory/", "packages/experimental/client-ui-knowledge/")):
        return "@desktop-ui"
    return "@spec-ledger"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Mechanical CI gate blocking new hardcoding, keyword regexes, non-const casts, and non-null assertions."
    )
    parser.add_argument(
        "--repo-root",
        type=pathlib.Path,
        default=pathlib.Path(__file__).resolve().parents[2],
        help="Worktree root directory.",
    )
    parser.add_argument(
        "--allowlist",
        type=pathlib.Path,
        default=None,
        help="Path to ratchet allowlist JSON (defaults to memory-system/scripts/no_hardcoding_allowlist.json).",
    )
    parser.add_argument("--check", action="store_true", help="Run the CI gate (exit 1 on new violations).")
    parser.add_argument("--strict-zero", action="store_true", help="Fail on ANY violation including allowlisted legacy ones.")
    parser.add_argument("--update-baseline", action="store_true", help="Write/ratchet the legacy allowlist JSON.")
    parser.add_argument("--json", action="store_true", help="Emit JSON output.")

    args = parser.parse_args(argv)
    repo_root = args.repo_root.resolve()
    allowlist_path = (
        args.allowlist.resolve()
        if args.allowlist
        else (repo_root / "memory-system/scripts/no_hardcoding_allowlist.json")
    )

    if not (args.check or args.update_baseline):
        parser.print_help()
        return 2

    ok, report = run_check(
        repo_root=repo_root,
        allowlist_path=allowlist_path,
        strict_zero=args.strict_zero,
        update_baseline=args.update_baseline,
    )
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        status = "PASS" if ok else "FAIL"
        print(f"[no-hardcoding-gate] {status} (files={report['files_scanned']}, total={report['total_violations']}, ceiling={report['allowlist_ceiling']})")
        print(json.dumps(report["violations_by_rule"], ensure_ascii=False, indent=2))
        if report["ratchet_savings"]:
            print(f"Ratchet savings ({len(report['ratchet_savings'])}):")
            for s in report["ratchet_savings"][:10]:
                print(f"  SAVE: {s}")
        if report["errors"]:
            print(f"Errors ({len(report['errors'])}):")
            for e in report["errors"]:
                print(f"  ERR:  {e}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
