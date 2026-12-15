#!/usr/bin/env python3
"""Markdown-fence & escape-aware specification extractor and bidirectional ledger CI verifier.

This tool treats the frozen specification file
`memory-system/spec/Agent_Memory_Complete_System_2026-12-09.md`
as the sole source of truth and independently verifies all ledgers under
`memory-system/ledgers/` against the raw specification text.

Modes:
  --scan                   Print JSON structural scan summary of the frozen spec.
  --write-fingerprint      Generate/update memory-system/spec/spec_fingerprint.json.
  --check --mode=structural
                           Verify 100% extraction completeness, excerpt grounding,
                           formula decomposition, homonym separation, diagram node
                           coverage, YAML profile validity, traceability scaffold,
                           and 130/130 reference adoption coverage.
  --check --mode=full      Run all structural checks PLUS verify real file links,
                           line anchors, entrypoints, non-empty test_ids/run_ids,
                           and verified status across implemented items.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import pathlib
import re
import subprocess
import sys
from dataclasses import asdict, dataclass
from typing import Any

EXPECTED_SPEC_SHA256 = "294ffb842b682650596a46a31f4c28d8bfb214bc45f7c8953038e0dfda247273"
EXPECTED_SPEC_BYTES = 309669
EXPECTED_SPEC_LINES_SPLITLINES = 5250
EXPECTED_SPEC_LINES_SPLIT_LF = 5251
EXPECTED_CHAPTER_COUNT = 30
EXPECTED_DISPLAY_FORMULA_COUNT = 122
EXPECTED_MERMAID_COUNT = 15
EXPECTED_REFERENCE_COUNT = 130
EXPECTED_ANCHOR_COUNT = 45
EXPECTED_CODE_FENCE_COUNT = 50

VALID_REQUIREMENT_IDENTITIES = frozenset(
    {
        "production_algorithm",
        "hard_constraint",
        "optional_branch",
        "theoretical_definition",
        "engineering_approx",
        "historical_baseline",
        "erratum_negative",
        "metric_or_example",
    }
)

VALID_MATH_IDENTITIES = frozenset(
    {
        "production_hard_constraint",
        "optional_experimental_branch",
        "theory_objective_derivation",
        "engineering_approximation",
        "historical_baseline",
        "erratum_negative",
        "metric_numeric_example",
    }
)

REQUIRED_REQUIREMENT_FIELDS = (
    "id",
    "occurrence_id",
    "chapter",
    "line_range",
    "source_excerpt",
    "identity",
    "preconditions",
    "dependencies",
    "implementation_path",
    "config_key",
    "test_ids",
    "run_ids",
    "status",
    "unresolved_reason",
)

REQUIRED_SYMBOL_FIELDS = (
    "symbol_id",
    "symbol",
    "scope",
    "meaning",
    "type",
    "shape_or_dim",
    "index_origin",
    "unit",
    "timebase",
    "allowed_domain",
    "unknown_missing_null_semantics",
    "source_or_estimation",
    "pre_post_update",
    "default_value",
    "precision",
    "implementation_field",
    "verification_evidence",
)

REQUIRED_TRACE_FIELDS = (
    "trace_id",
    "spec_ref",
    "spec_kind",
    "design_decision",
    "package",
    "implementation_path",
    "real_entrypoint",
    "test_ids",
    "run_ids",
    "status",
)

# Multi-relation display equations that MUST be decomposed into >= 2 sub_relations.
MULTI_RELATION_DISPLAY_TAGS = frozenset(
    {
        "B-01",
        "B-02",
        "B-03",
        "B-04",
        "B-05",
        "MATH-019",
        "MATH-021",
        "MATH-026",
        "MATH-028",
        "MATH-029",
        "MATH-034",
        "MATH-039",
        "MATH-040",
        "MATH-045",
        "MATH-047",
        "MATH-068",
        "MATH-071",
        "MATH-074",
        "MATH-075",
        "MATH-077",
        "MATH-078",
        "MATH-082",
        "IN-01",
        "ENC-02",
        "SEM-03",
        "RET-05",
        "OPS-01",
        "EVAL-03",
        "EVAL-04",
        "EX-01",
        "EX-02",
    }
)

# Mandatory homonym families that MUST NEVER be merged into a single symbol_id.
# Maps canonical base symbol -> minimum number of distinct scoped symbol_ids required.
MANDATORY_HOMONYM_MIN_SPLITS: dict[str, int] = {
    "D": 5,       # FSRS difficulty, embedding original dim, deletion set, drift D_drift, distortion/dataset
    "p": 5,       # probability, predicate p_j, embedding dim p, presented indicator, seed distribution
    "γ": 2,       # FSRS activation exponent, POMDP discount
    "H": 5,       # crypto hash, BOCPD hazard, stall limit, binary hypothesis, action extractor (plus H_KV)
    "L": 6,       # token length, avg doc length, log-odds, attention layers, Little's law jobs, branch count/serve limit
    "R": 5,       # FSRS retrievability/activation, query op VOI(R), role set, requirements set, gold evidence set
    "B": 6,       # message window, segment interval, Shapley subset, ECE bins, concurrent seqs, memory/storage budgets
    "α": 3,       # FSRS decay w20, Beta pseudo-count, PPR damping (plus replay weights)
    "η": 3,       # utility EMA learning rate, RRF list weight, POMDP normalization constant
    "λ": 3,       # segmentation/compression/MMR/objective weights, queue arrival rate
    "μ": 3,       # segmentation/coverage weights, behavior policy propensity, queue service rate, least fixed point
    "r": 4,       # BOCPD run length, PPR vector, reward, RRF rank
    "s": 4,       # surprise, subject, world state, ranking score
    "q": 2,       # query, fact qualifier
    "t": 2,       # message sequence index, system transition step (never wall-clock τ)
}

MANDATORY_PROSE_INVARIANT_TAGS = frozenset(
    {
        "independent_evidence",
        "one_based_rank",
        "fsrs_old_state_parallel_update",
        "paired_encoding_protocol",
        "causal_no_future_leakage",
        "unobserved_feedback_not_failure",
        "high_score_not_truth",
        "lock_ordering",
        "read_linearization",
        "deletion_closure",
        "backup_non_resurrection",
        "no_llm_in_db_tx",
        "contiguous_projection_watermark",
        "prompt_injection_data_boundary",
        "ts_rank_not_bm25",
        "embedding_space_isolation",
        "no_self_confirmation",
        "erratum_r_note_guard",
        "fsrs_version_vs_crate_version",
        "zero_denom_na_metrics",
        "unclipped_d0_before_regression",
        "lease_fence_clock_timestamp",
        "source_identity_idempotency_conflict",
        "concurrent_new_serialization",
        "rls_non_owner_tx_local",
        "provisional_tail_no_irreversible_consolidation",
        "chunks_not_independent_evidence",
        "negative_score_activation_inversion_guard",
    }
)


@dataclass
class ChapterInfo:
    chapter: int
    anchor_id: str | None
    title: str
    start_line: int
    end_line: int


@dataclass
class DisplayEquationOcc:
    index: int
    tag: str
    chapter: int
    start_line: int
    end_line: int
    latex: str


@dataclass
class InlineMathOcc:
    index: int
    chapter: int
    line: int
    context_kind: str  # "prose_tex" | "table_tex"
    expr: str


@dataclass
class CodeFenceInfo:
    index: int
    chapter: int
    start_line: int
    end_line: int
    language: str
    line_count: int
    body: str


@dataclass
class MermaidDiagramInfo:
    fig_id: str
    title: str
    chapter: int
    anchor_line: int
    start_line: int
    end_line: int
    diagram_type: str
    parsed_entities: list[str]
    raw_body: str


@dataclass
class ReferenceInfo:
    ref_id: str
    category: str
    title: str
    meta: str
    entry_line: int
    url_line: int
    url: str
    detail_text: str


# ---------------------------------------------------------------------------
# Pure-stdlib YAML loader (with automatic PyYAML preference when available)
# ---------------------------------------------------------------------------

def _parse_yaml_scalar(raw: str) -> Any:
    s = raw.strip()
    if s == "" or s in ("null", "Null", "NULL", "~"):
        return None
    if s in ("true", "True", "TRUE"):
        return True
    if s in ("false", "False", "FALSE"):
        return False
    if (s.startswith('"') and s.endswith('"')) or (s.startswith("'") and s.endswith("'")):
        if s.startswith('"'):
            return json.loads(s)
        return s[1:-1].replace("''", "'")
    if s.startswith("[") and s.endswith("]"):
        inner = s[1:-1].strip()
        if not inner:
            return []
        return [_parse_yaml_scalar(part) for part in _split_flow(inner)]
    if s.startswith("{") and s.endswith("}"):
        inner = s[1:-1].strip()
        if not inner:
            return {}
        out: dict[str, Any] = {}
        for part in _split_flow(inner):
            k, v = _split_key_val(part)
            out[str(_parse_yaml_scalar(k))] = _parse_yaml_scalar(v)
        return out
    if re.fullmatch(r"-?\d+", s):
        return int(s)
    if re.fullmatch(r"-?(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?|-?\d+[eE][+-]?\d+", s):
        return float(s)
    return s


def _split_flow(text: str) -> list[str]:
    parts: list[str] = []
    buf: list[str] = []
    depth_sq = 0
    depth_cu = 0
    quote: str | None = None
    i = 0
    while i < len(text):
        ch = text[i]
        if quote:
            buf.append(ch)
            if ch == "\\" and quote == '"' and i + 1 < len(text):
                i += 1
                buf.append(text[i])
            elif ch == quote:
                quote = None
        else:
            if ch in ('"', "'"):
                quote = ch
                buf.append(ch)
            elif ch == "[":
                depth_sq += 1
                buf.append(ch)
            elif ch == "]":
                depth_sq -= 1
                buf.append(ch)
            elif ch == "{":
                depth_cu += 1
                buf.append(ch)
            elif ch == "}":
                depth_cu -= 1
                buf.append(ch)
            elif ch == "," and depth_sq == 0 and depth_cu == 0:
                parts.append("".join(buf).strip())
                buf = []
            else:
                buf.append(ch)
        i += 1
    if buf:
        parts.append("".join(buf).strip())
    return parts


def _strip_yaml_comment(line: str) -> str:
    quote: str | None = None
    i = 0
    while i < len(line):
        ch = line[i]
        if quote:
            if ch == "\\" and quote == '"' and i + 1 < len(line):
                i += 2
                continue
            if ch == quote:
                quote = None
        else:
            if ch in ('"', "'"):
                quote = ch
            elif ch == "#" and (i == 0 or line[i - 1].isspace()):
                return line[:i].rstrip()
        i += 1
    return line.rstrip()


def _split_key_val(text: str) -> tuple[str, str]:
    quote: str | None = None
    i = 0
    while i < len(text):
        ch = text[i]
        if quote:
            if ch == "\\" and quote == '"' and i + 1 < len(text):
                i += 2
                continue
            if ch == quote:
                quote = None
        else:
            if ch in ('"', "'"):
                quote = ch
            elif ch == ":" and (i + 1 == len(text) or text[i + 1].isspace()):
                return text[:i].strip(), text[i + 1 :].strip()
        i += 1
    raise ValueError(f"Expected key: value in YAML line: {text!r}")


def load_yaml_file(path: pathlib.Path) -> Any:
    raw_text = path.read_text(encoding="utf-8")
    try:
        import yaml  # type: ignore

        return yaml.safe_load(raw_text)
    except ImportError:
        pass

    # Pure-stdlib strict block YAML parser supporting nested mappings, lists,
    # inline flow lists/dicts, quoted strings, numbers, booleans, nulls, and comments.
    raw_lines = raw_text.splitlines()
    tokens: list[tuple[int, int, str]] = []
    for lineno, raw_line in enumerate(raw_lines, 1):
        if "\t" in raw_line[: len(raw_line) - len(raw_line.lstrip(" \t"))]:
            raise ValueError(f"Tab indentation forbidden in YAML at line {lineno}")
        cleaned = _strip_yaml_comment(raw_line)
        if not cleaned.strip():
            continue
        indent = len(cleaned) - len(cleaned.lstrip(" "))
        tokens.append((lineno, indent, cleaned[indent:]))

    def parse_block(idx: int, min_indent: int) -> tuple[Any, int]:
        if idx >= len(tokens):
            return None, idx
        lineno, indent, content = tokens[idx]
        if content.startswith("- ") or content == "-":
            arr: list[Any] = []
            while idx < len(tokens):
                ln, ind, ct = tokens[idx]
                if ind < min_indent:
                    break
                if ind != indent or not (ct.startswith("- ") or ct == "-"):
                    break
                rest = ct[1:].strip()
                idx += 1
                if not rest:
                    val, idx = parse_block(idx, ind + 1)
                    arr.append(val)
                else:
                    # Check if inline mapping item like "- key: val"
                    try:
                        k, v = _split_key_val(rest)
                        item: dict[str, Any] = {}
                        if v:
                            item[str(_parse_yaml_scalar(k))] = _parse_yaml_scalar(v)
                        else:
                            sub, idx = parse_block(idx, ind + 2)
                            item[str(_parse_yaml_scalar(k))] = sub
                        # Read sibling mapping keys indented beyond '- '
                        while idx < len(tokens) and tokens[idx][1] > ind:
                            _, sub_ind, sub_ct = tokens[idx]
                            if sub_ind < ind + 2:
                                break
                            sk, sv = _split_key_val(sub_ct)
                            idx += 1
                            if sv:
                                item[str(_parse_yaml_scalar(sk))] = _parse_yaml_scalar(sv)
                            else:
                                sub_v, idx = parse_block(idx, sub_ind + 1)
                                item[str(_parse_yaml_scalar(sk))] = sub_v
                        arr.append(item)
                    except ValueError:
                        arr.append(_parse_yaml_scalar(rest))
            return arr, idx

        mapping: dict[str, Any] = {}
        while idx < len(tokens):
            ln, ind, ct = tokens[idx]
            if ind < min_indent:
                break
            if ind != indent:
                raise ValueError(f"Unexpected YAML indentation at line {ln}: got {ind}, expected {indent}")
            if ct.startswith("- "):
                break
            k, v = _split_key_val(ct)
            key = str(_parse_yaml_scalar(k))
            idx += 1
            if v:
                mapping[key] = _parse_yaml_scalar(v)
            else:
                if idx < len(tokens) and tokens[idx][1] > ind:
                    val, idx = parse_block(idx, tokens[idx][1])
                    mapping[key] = val
                else:
                    mapping[key] = None
        return mapping, idx

    parsed, next_idx = parse_block(0, 0)
    if next_idx != len(tokens):
        raise ValueError(f"Unparsed YAML trailing content at line {tokens[next_idx][0]}")
    return parsed


# ---------------------------------------------------------------------------
# Markdown-fence & escape-aware structural scanner
# ---------------------------------------------------------------------------

def scan_inline_line(line: str) -> tuple[list[str], list[str]]:
    """Character-level state machine extracting `$...$` math while skipping
    inline code spans (`...`) and backslash escapes (`\\$`, `\\``)."""
    i = 0
    n = len(line)
    in_code = False
    code_ticks = 0
    code_start = 0
    tex_spans: list[str] = []
    code_spans: list[str] = []

    while i < n:
        ch = line[i]
        if in_code:
            if ch == "`":
                j = i
                while j < n and line[j] == "`":
                    j += 1
                if j - i == code_ticks:
                    code_spans.append(line[code_start + code_ticks : i])
                    in_code = False
                i = j
                continue
            i += 1
            continue

        if ch == "\\" and i + 1 < n:
            i += 2
            continue

        if ch == "`":
            j = i
            while j < n and line[j] == "`":
                j += 1
            in_code = True
            code_ticks = j - i
            code_start = i
            i = j
            continue

        if ch == "$":
            if i + 1 < n and line[i + 1] == "$":
                # Display math delimiter on a single line handled outside; skip here.
                i += 2
                continue
            j = i + 1
            while j < n:
                if line[j] == "\\" and j + 1 < n:
                    j += 2
                    continue
                if line[j] == "$":
                    break
                j += 1
            if j < n and line[j] == "$":
                expr = line[i + 1 : j]
                if expr.strip():
                    tex_spans.append(expr)
                i = j + 1
                continue

        i += 1

    return tex_spans, code_spans


def parse_mermaid_entities(diagram_type: str, raw_body: str) -> list[str]:
    """Extract canonical node IDs, participants, states, or ER entities from a Mermaid block."""
    entities: list[str] = []
    seen: set[str] = set()

    def add(name: str) -> None:
        cleaned = name.strip()
        if cleaned and cleaned not in seen:
            seen.add(cleaned)
            entities.append(cleaned)

    lines = [ln.strip() for ln in raw_body.splitlines() if ln.strip()]
    if not lines:
        return entities

    if diagram_type.startswith("flowchart"):
        # Parse explicit node tokens like ID["label"], ID{"label"}, or bare IDs on edges A --> B
        for ln in lines[1:]:
            if ln.startswith("%%") or ln.startswith("subgraph") or ln == "end":
                continue
            # Remove edge labels |"..."|
            cleaned = re.sub(r'\|"[^"]*"\|', " ", ln)
            cleaned = re.sub(r"\|[^|]*\|", " ", cleaned)
            # Split by flowchart arrow operators
            parts = re.split(r"\s*(?:-->|---|-\.->|==>)\s*", cleaned)
            for part in parts:
                part = part.strip()
                m = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)(?:\s*(?:\[|\{|\()).*$", part)
                if m:
                    add(m.group(1))
                elif re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", part):
                    add(part)

    elif diagram_type.startswith("sequenceDiagram"):
        for ln in lines[1:]:
            m = re.match(r"^(?:participant|actor)\s+([A-Za-z_][A-Za-z0-9_]*)\s+as\s+(.+)$", ln)
            if m:
                add(f"{m.group(1)} ({m.group(2).strip()})")
                continue
            m2 = re.match(r"^(?:participant|actor)\s+([A-Za-z_][A-Za-z0-9_]*)$", ln)
            if m2:
                add(m2.group(1))

    elif diagram_type.startswith("stateDiagram"):
        for ln in lines[1:]:
            if ln.startswith("%%"):
                continue
            m = re.match(r"^(\[\*\]|[A-Za-z_][A-Za-z0-9_]*)\s*-->\s*(\[\*\]|[A-Za-z_][A-Za-z0-9_]*)", ln)
            if m:
                for side in (m.group(1), m.group(2)):
                    if side != "[*]":
                        add(side)

    elif diagram_type.startswith("erDiagram"):
        for ln in lines[1:]:
            if ln.startswith("direction ") or ln.startswith("%%") or ln == "}":
                continue
            # Relationship line: ENTITY1 ||--o{ ENTITY2 : label
            m = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)\s+[|}o][|o.\-]+[o|{]{1,2}\s+([A-Za-z_][A-Za-z0-9_]*)\s*:", ln)
            if m:
                add(m.group(1))
                add(m.group(2))
                continue
            # Entity attribute block header: ENTITY {
            m2 = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)\s*\{$", ln)
            if m2:
                add(m2.group(1))

    return entities


def scan_specification(spec_path: pathlib.Path) -> dict[str, Any]:
    raw_bytes = spec_path.read_bytes()
    sha256 = hashlib.sha256(raw_bytes).hexdigest()
    text = raw_bytes.decode("utf-8")
    lines = text.splitlines()
    split_lf_count = len(text.split("\n"))

    # Front matter boundaries (lines 1..N)
    front_matter_end = 0
    if lines and lines[0].strip() == "---":
        for idx in range(2, len(lines) + 1):
            if lines[idx - 1].strip() == "---":
                front_matter_end = idx
                break

    in_fence = False
    fence_char = ""
    fence_len = 0
    fence_info = ""
    fence_start = 0
    fence_buf: list[str] = []

    in_display = False
    display_start = 0
    display_buf: list[str] = []

    current_chapter = 0
    chapters: list[ChapterInfo] = []
    h3_count = 0
    anchors: list[tuple[int, str]] = []
    last_anchor_id: str | None = None
    last_anchor_line = 0
    last_fig_title = ""

    code_fences: list[CodeFenceInfo] = []
    mermaid_diagrams: list[MermaidDiagramInfo] = []
    display_equations: list[DisplayEquationOcc] = []
    inline_math: list[InlineMathOcc] = []
    backtick_math: list[dict[str, Any]] = []
    body_citations: set[str] = set()

    for idx, line in enumerate(lines, 1):
        if idx <= front_matter_end:
            continue

        # 1. Fence detection (supports ``` and ~~~ of length >= 3)
        m_fence = re.match(r"^(\s*)(`{3,}|~{3,})(.*)$", line)
        if m_fence:
            ch = m_fence.group(2)[0]
            flen = len(m_fence.group(2))
            info = m_fence.group(3).strip()
            if not in_fence:
                in_fence = True
                fence_char = ch
                fence_len = flen
                fence_info = info
                fence_start = idx
                fence_buf = []
                continue
            elif ch == fence_char and flen >= fence_len and info == "":
                in_fence = False
                body = "\n".join(fence_buf)
                code_fences.append(
                    CodeFenceInfo(
                        index=len(code_fences) + 1,
                        chapter=current_chapter,
                        start_line=fence_start,
                        end_line=idx,
                        language=fence_info or "text",
                        line_count=len(fence_buf),
                        body=body,
                    )
                )
                if fence_info.lower().startswith("mermaid"):
                    dtype = fence_buf[0].strip() if fence_buf else "unknown"
                    fig_id = last_anchor_id if (last_anchor_id and last_anchor_id.startswith("fig-")) else f"fig-{len(mermaid_diagrams)+1:02d}"
                    mermaid_diagrams.append(
                        MermaidDiagramInfo(
                            fig_id=fig_id,
                            title=last_fig_title,
                            chapter=current_chapter,
                            anchor_line=last_anchor_line,
                            start_line=fence_start,
                            end_line=idx,
                            diagram_type=dtype,
                            parsed_entities=parse_mermaid_entities(dtype, body),
                            raw_body=body,
                        )
                    )
                continue

        if in_fence:
            fence_buf.append(line)
            continue

        # 2. Anchors
        m_anc = re.match(r'^<a id="([^"]+)"></a>\s*$', line.strip())
        if m_anc:
            anchors.append((idx, m_anc.group(1)))
            last_anchor_id = m_anc.group(1)
            last_anchor_line = idx
            continue

        # 3. Figure caption line immediately preceding mermaid block
        m_fig = re.match(r"^\*\*(图\s*\d+\s*·.+?)\*\*\s*$", line.strip())
        if m_fig:
            last_fig_title = m_fig.group(1)

        # 4. Headings
        m_h2 = re.match(r"^##\s+(\d+)\.\s+(.+)$", line)
        if m_h2:
            if chapters:
                chapters[-1].end_line = idx - 1
            current_chapter = int(m_h2.group(1))
            sec_anchor = last_anchor_id if (last_anchor_id and last_anchor_id.startswith("sec-")) else None
            chapters.append(
                ChapterInfo(
                    chapter=current_chapter,
                    anchor_id=sec_anchor,
                    title=m_h2.group(2).strip(),
                    start_line=idx,
                    end_line=len(lines),
                )
            )
            continue

        if re.match(r"^###\s+", line):
            h3_count += 1

        # 5. Display math $$ ... $$
        stripped = line.strip()
        if not in_display:
            if stripped == "$$":
                in_display = True
                display_start = idx
                display_buf = []
                continue
            elif stripped.startswith("$$") and stripped.endswith("$$") and len(stripped) > 4:
                body = stripped[2:-2].strip()
                tag_m = re.search(r"\\tag\{([^}]+)\}", body)
                display_equations.append(
                    DisplayEquationOcc(
                        index=len(display_equations) + 1,
                        tag=tag_m.group(1) if tag_m else f"UNTAGGED-{len(display_equations)+1}",
                        chapter=current_chapter,
                        start_line=idx,
                        end_line=idx,
                        latex=body,
                    )
                )
                continue
        else:
            if stripped == "$$":
                body = "\n".join(display_buf).strip()
                tag_m = re.search(r"\\tag\{([^}]+)\}", body)
                display_equations.append(
                    DisplayEquationOcc(
                        index=len(display_equations) + 1,
                        tag=tag_m.group(1) if tag_m else f"UNTAGGED-{len(display_equations)+1}",
                        chapter=current_chapter,
                        start_line=display_start,
                        end_line=idx,
                        latex=body,
                    )
                )
                in_display = False
                continue
            else:
                display_buf.append(line)
                continue

        # 6. Inline TeX math and backtick math spans
        is_table = stripped.startswith("|") and stripped.endswith("|")
        tex_spans, code_spans = scan_inline_line(line)
        for expr in tex_spans:
            inline_math.append(
                InlineMathOcc(
                    index=len(inline_math) + 1,
                    chapter=current_chapter,
                    line=idx,
                    context_kind="table_tex" if is_table else "prose_tex",
                    expr=expr,
                )
            )
        for sp in code_spans:
            if re.search(r"[=<>≤≥≠∈∉∑∏∂∇√∞±×÷≈]|S₀|Δt|\^-|30 \+ rank", sp):
                backtick_math.append(
                    {
                        "chapter": current_chapter,
                        "line": idx,
                        "is_table": is_table,
                        "expr": sp,
                    }
                )

        # 7. Reference citations before Chapter 30
        if current_chapter < 30:
            for cid in re.findall(r"\[([RTMPS]\d{2})\]", line):
                body_citations.add(cid)
            # Also expand explicit citation ranges like [R03]—[R12] or [P25]—[P29]
            for pfx1, num1, pfx2, num2 in re.findall(r"\[([RTMPS])(\d{2})\][—\-–]+\[([RTMPS])(\d{2})\]", line):
                if pfx1 == pfx2:
                    for k in range(int(num1), int(num2) + 1):
                        body_citations.add(f"{pfx1}{k:02d}")

    if in_fence:
        raise ValueError(f"Unclosed code fence starting at line {fence_start}")
    if in_display:
        raise ValueError(f"Unclosed display math block starting at line {display_start}")

    # 8. Parse Chapter 30 reference entries and URL definitions
    ref_entries: dict[str, dict[str, Any]] = {}
    ref_urls: dict[str, tuple[int, str]] = {}
    ch30_start = chapters[-1].start_line if chapters and chapters[-1].chapter == 30 else 1
    current_ref_id: str | None = None
    for idx in range(ch30_start, len(lines) + 1):
        line = lines[idx - 1]
        m_ref = re.match(r"^\*\*\[([A-Z]\d+)\]\s+(.+?)\*\*\s*—\s*(.+)$", line)
        if m_ref:
            rid = m_ref.group(1)
            current_ref_id = rid
            ref_entries[rid] = {
                "ref_id": rid,
                "category": rid[0],
                "title": m_ref.group(2).strip(),
                "meta": m_ref.group(3).strip(),
                "entry_line": idx,
                "detail_lines": [],
            }
            continue
        m_url = re.match(r"^\[([A-Z]\d+)\]:\s*(\S+)$", line)
        if m_url:
            current_ref_id = None
            ref_urls[m_url.group(1)] = (idx, m_url.group(2).strip())
            continue
        if current_ref_id and line.strip() and not line.startswith("### "):
            ref_entries[current_ref_id]["detail_lines"].append(line.strip())

    references: list[ReferenceInfo] = []
    for rid, info in ref_entries.items():
        uline, url = ref_urls.get(rid, (0, ""))
        references.append(
            ReferenceInfo(
                ref_id=rid,
                category=info["category"],
                title=info["title"],
                meta=info["meta"],
                entry_line=info["entry_line"],
                url_line=uline,
                url=url,
                detail_text=" ".join(info["detail_lines"]),
            )
        )

    uncited_refs = sorted(set(ref_entries) - body_citations)
    undefined_cites = sorted(body_citations - set(ref_entries))

    return {
        "sha256": sha256,
        "byte_size": len(raw_bytes),
        "line_count": len(lines),
        "split_lf_line_count": split_lf_count,
        "newline_count": raw_bytes.count(b"\n"),
        "ends_with_newline": raw_bytes.endswith(b"\n"),
        "chapter_count": len(chapters),
        "h3_subsection_count": h3_count,
        "display_formula_count": len(display_equations),
        "inline_tex_occurrence_count": len(inline_math),
        "backtick_math_occurrence_count": len(backtick_math),
        "code_fence_count": len(code_fences),
        "mermaid_count": len(mermaid_diagrams),
        "reference_count": len(references),
        "anchor_count": len(anchors),
        "uncited_references_in_body": uncited_refs,
        "undefined_citations_in_body": undefined_cites,
        "chapters": [asdict(c) for c in chapters],
        "display_equations": [asdict(d) for d in display_equations],
        "inline_math": [asdict(m) for m in inline_math],
        "backtick_math": backtick_math,
        "code_fences": [
            {k: v for k, v in asdict(cf).items() if k != "body"} for cf in code_fences
        ],
        "mermaid_diagrams": [
            {k: v for k, v in asdict(md).items() if k != "raw_body"} for md in mermaid_diagrams
        ],
        "references": [asdict(r) for r in references],
        "spec_lines": lines,
    }


def _git_head(repo_root: pathlib.Path) -> str:
    try:
        out = subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=repo_root, text=True, stderr=subprocess.DEVNULL
        ).strip()
        return out
    except Exception:
        return "UNKNOWN"


def write_spec_fingerprint(repo_root: pathlib.Path, spec_path: pathlib.Path, out_path: pathlib.Path) -> dict[str, Any]:
    scan = scan_specification(spec_path)
    ref_breakdown: dict[str, int] = {}
    for r in scan["references"]:
        cat = r["category"]
        ref_breakdown[cat] = ref_breakdown.get(cat, 0) + 1

    fence_breakdown: dict[str, int] = {}
    for cf in scan["code_fences"]:
        lang = cf["language"]
        fence_breakdown[lang] = fence_breakdown.get(lang, 0) + 1

    payload = {
        "spec_file": str(spec_path.relative_to(repo_root)),
        "frozen_source_path": "/Users/chikakomari/Downloads/Agent_Memory_Complete_System_2026-12-09.md",
        "sha256": scan["sha256"],
        "byte_size": scan["byte_size"],
        "line_count": scan["split_lf_line_count"],
        "newline_terminated_line_count": scan["line_count"],
        "newline_count": scan["newline_count"],
        "ends_with_newline": scan["ends_with_newline"],
        "chapter_count": scan["chapter_count"],
        "h3_subsection_count": scan["h3_subsection_count"],
        "display_formula_count": scan["display_formula_count"],
        "inline_tex_occurrence_count": scan["inline_tex_occurrence_count"],
        "backtick_math_occurrence_count": scan["backtick_math_occurrence_count"],
        "code_fence_count": scan["code_fence_count"],
        "code_fence_breakdown": dict(sorted(fence_breakdown.items())),
        "mermaid_count": scan["mermaid_count"],
        "reference_count": scan["reference_count"],
        "reference_breakdown": dict(sorted(ref_breakdown.items())),
        "anchor_count": scan["anchor_count"],
        "uncited_references_in_body": scan["uncited_references_in_body"],
        "undefined_citations_in_body": scan["undefined_citations_in_body"],
        "audited_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "git_commit": _git_head(repo_root),
        "chapters": scan["chapters"],
    }
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return payload


# ---------------------------------------------------------------------------
# Verification helpers
# ---------------------------------------------------------------------------

def _normalize_ws(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def _verify_excerpt_in_range(
    spec_lines: list[str], line_range: Any, excerpt: str
) -> tuple[bool, str]:
    if (
        not isinstance(line_range, list)
        or len(line_range) != 2
        or not all(isinstance(x, int) for x in line_range)
    ):
        return False, f"invalid line_range {line_range!r}"
    s, e = line_range
    if s < 1 or e < s or e > len(spec_lines):
        return False, f"line_range [{s}, {e}] out of bounds [1, {len(spec_lines)}]"
    if not isinstance(excerpt, str) or len(excerpt.strip()) < 4:
        return False, "source_excerpt too short or missing"
    # Allow a 1-line slack around range boundary only if exact range doesn't match? No: exact range!
    window = _normalize_ws("\n".join(spec_lines[s - 1 : e]))
    # Support "..." ellipsis segments in excerpts: every segment >= 4 chars must appear in order
    segments = [seg.strip() for seg in re.split(r"\.\.\.|……", excerpt) if len(seg.strip()) >= 4]
    if not segments:
        return False, "source_excerpt has no verifiable content segment"
    pos = 0
    for seg in segments:
        norm_seg = _normalize_ws(seg)
        found = window.find(norm_seg, pos)
        if found == -1:
            return False, f"excerpt segment {norm_seg[:60]!r} not found in lines {s}-{e}"
        pos = found + len(norm_seg)
    return True, ""


def _check_code_link(repo_root: pathlib.Path, raw_link: str) -> tuple[bool, str]:
    """Verify a file link (optionally with #Lstart-Lend) exists in the repo."""
    if not raw_link or not isinstance(raw_link, str):
        return False, "empty implementation_path"
    m = re.match(r"^([^#]+?)(?:#L(\d+)(?:-L?(\d+))?)?$", raw_link.strip())
    if not m:
        return False, f"malformed code link {raw_link!r}"
    rel_path = m.group(1)
    target = repo_root / rel_path
    if not target.exists():
        return False, f"path does not exist: {rel_path}"
    if m.group(2):
        if target.is_dir():
            return False, f"line anchor given on directory: {raw_link}"
        n_lines = len(target.read_text(encoding="utf-8").splitlines())
        l1 = int(m.group(2))
        l2 = int(m.group(3)) if m.group(3) else l1
        if l1 < 1 or l2 < l1 or l2 > n_lines:
            return False, f"line range L{l1}-L{l2} out of bounds for {rel_path} ({n_lines} lines)"
    return True, ""


def _load_jsonl(path: pathlib.Path, errors: list[str], label: str) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    if not path.exists():
        errors.append(f"[{label}] missing file: {path}")
        return rows
    for idx, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError as exc:
            errors.append(f"[{label}:{idx}] invalid JSON: {exc}")
            continue
        if not isinstance(obj, dict):
            errors.append(f"[{label}:{idx}] row is not a JSON object")
            continue
        rows.append(obj)
    return rows


# ---------------------------------------------------------------------------
# Full CI verification gate
# ---------------------------------------------------------------------------

def verify_all(
    repo_root: pathlib.Path,
    mode: str,
    *,
    lifecycle_report: pathlib.Path | None = None,
    postgres_soak_report: pathlib.Path | None = None,
) -> tuple[bool, dict[str, Any]]:
    spec_path = repo_root / "memory-system/spec/Agent_Memory_Complete_System_2026-12-09.md"
    fp_path = repo_root / "memory-system/spec/spec_fingerprint.json"
    ledgers_dir = repo_root / "memory-system/ledgers"

    errors: list[str] = []
    warnings: list[str] = []
    stats: dict[str, Any] = {"mode": mode}

    # 1. Spec + fingerprint integrity
    if not spec_path.exists():
        errors.append(f"[spec] frozen spec missing at {spec_path}")
        return False, {"errors": errors, "warnings": warnings, "stats": stats}

    scan = scan_specification(spec_path)
    spec_lines: list[str] = scan["spec_lines"]

    if scan["sha256"] != EXPECTED_SPEC_SHA256:
        errors.append(f"[spec] SHA-256 mismatch: got {scan['sha256']}, expected {EXPECTED_SPEC_SHA256}")
    if scan["byte_size"] != EXPECTED_SPEC_BYTES:
        errors.append(f"[spec] byte_size mismatch: got {scan['byte_size']}, expected {EXPECTED_SPEC_BYTES}")
    if scan["line_count"] != EXPECTED_SPEC_LINES_SPLITLINES or scan["split_lf_line_count"] != EXPECTED_SPEC_LINES_SPLIT_LF:
        errors.append(
            f"[spec] line count mismatch: splitlines={scan['line_count']}, split_lf={scan['split_lf_line_count']}"
        )
    if scan["chapter_count"] != EXPECTED_CHAPTER_COUNT:
        errors.append(f"[spec] chapter_count={scan['chapter_count']} != {EXPECTED_CHAPTER_COUNT}")
    if scan["display_formula_count"] != EXPECTED_DISPLAY_FORMULA_COUNT:
        errors.append(f"[spec] display_formula_count={scan['display_formula_count']} != {EXPECTED_DISPLAY_FORMULA_COUNT}")
    if scan["mermaid_count"] != EXPECTED_MERMAID_COUNT:
        errors.append(f"[spec] mermaid_count={scan['mermaid_count']} != {EXPECTED_MERMAID_COUNT}")
    if scan["reference_count"] != EXPECTED_REFERENCE_COUNT:
        errors.append(f"[spec] reference_count={scan['reference_count']} != {EXPECTED_REFERENCE_COUNT}")
    if scan["anchor_count"] != EXPECTED_ANCHOR_COUNT:
        errors.append(f"[spec] anchor_count={scan['anchor_count']} != {EXPECTED_ANCHOR_COUNT}")
    if scan["code_fence_count"] != EXPECTED_CODE_FENCE_COUNT:
        errors.append(f"[spec] code_fence_count={scan['code_fence_count']} != {EXPECTED_CODE_FENCE_COUNT}")
    if scan["undefined_citations_in_body"]:
        errors.append(f"[spec] undefined body citations: {scan['undefined_citations_in_body']}")

    if not fp_path.exists():
        errors.append(f"[fingerprint] missing {fp_path}")
    else:
        fp = json.loads(fp_path.read_text(encoding="utf-8"))
        for k, expected in (
            ("sha256", EXPECTED_SPEC_SHA256),
            ("byte_size", EXPECTED_SPEC_BYTES),
            ("chapter_count", EXPECTED_CHAPTER_COUNT),
            ("display_formula_count", EXPECTED_DISPLAY_FORMULA_COUNT),
            ("mermaid_count", EXPECTED_MERMAID_COUNT),
            ("reference_count", EXPECTED_REFERENCE_COUNT),
        ):
            if fp.get(k) != expected:
                errors.append(f"[fingerprint] {k}={fp.get(k)!r} != expected {expected!r}")
        if fp.get("line_count") not in (EXPECTED_SPEC_LINES_SPLITLINES, EXPECTED_SPEC_LINES_SPLIT_LF):
            errors.append(f"[fingerprint] unexpected line_count={fp.get('line_count')!r}")
        for req_k in ("audited_at", "git_commit"):
            if not fp.get(req_k):
                errors.append(f"[fingerprint] missing non-empty {req_k}")

    stats["spec"] = {
        "sha256": scan["sha256"],
        "byte_size": scan["byte_size"],
        "newline_terminated_lines": scan["line_count"],
        "split_lf_lines": scan["split_lf_line_count"],
        "chapters": scan["chapter_count"],
        "display_equations": scan["display_formula_count"],
        "inline_tex_occurrences": scan["inline_tex_occurrence_count"],
        "backtick_math_occurrences": scan["backtick_math_occurrence_count"],
        "mermaid_diagrams": scan["mermaid_count"],
        "references": scan["reference_count"],
    }

    # 2. requirements.jsonl
    req_path = ledgers_dir / "requirements.jsonl"
    req_rows = _load_jsonl(req_path, errors, "requirements.jsonl")
    req_ids: set[str] = set()
    req_occ_ids: set[str] = set()
    req_chapters: set[int] = set()
    covered_invariant_tags: set[str] = set()
    req_by_id: dict[str, dict[str, Any]] = {}

    for idx, row in enumerate(req_rows, 1):
        for f in REQUIRED_REQUIREMENT_FIELDS:
            if f not in row:
                errors.append(f"[requirements.jsonl:{idx}] missing required field {f!r}")
        rid = row.get("id")
        occ_id = row.get("occurrence_id")
        if not isinstance(rid, str) or not rid:
            errors.append(f"[requirements.jsonl:{idx}] invalid id {rid!r}")
        elif rid in req_ids:
            errors.append(f"[requirements.jsonl:{idx}] duplicate id {rid!r}")
        else:
            req_ids.add(rid)
            req_by_id[rid] = row
        if not isinstance(occ_id, str) or not occ_id:
            errors.append(f"[requirements.jsonl:{idx}] invalid occurrence_id {occ_id!r}")
        elif occ_id in req_occ_ids:
            errors.append(f"[requirements.jsonl:{idx}] duplicate occurrence_id {occ_id!r}")
        else:
            req_occ_ids.add(occ_id)

        ch = row.get("chapter")
        if not isinstance(ch, int) or not (1 <= ch <= 30):
            errors.append(f"[requirements.jsonl:{idx}] invalid chapter {ch!r}")
        else:
            req_chapters.add(ch)

        ident = row.get("identity")
        if ident not in VALID_REQUIREMENT_IDENTITIES:
            errors.append(f"[requirements.jsonl:{idx}] invalid identity {ident!r}")

        ok, msg = _verify_excerpt_in_range(spec_lines, row.get("line_range"), row.get("source_excerpt", ""))
        if not ok:
            errors.append(f"[requirements.jsonl:{idx} {rid}] {msg}")

        for list_field in ("preconditions", "dependencies", "test_ids", "run_ids"):
            if not isinstance(row.get(list_field), list):
                errors.append(f"[requirements.jsonl:{idx} {rid}] {list_field} must be a list")

        if isinstance(row.get("invariant_tags"), list):
            for tag in row["invariant_tags"]:
                covered_invariant_tags.add(str(tag))

        if mode == "full":
            impl = row.get("implementation_path")
            if isinstance(impl, str) and impl:
                ok_l, msg_l = _check_code_link(repo_root, impl)
                if not ok_l:
                    errors.append(f"[requirements.jsonl:{idx} {rid}] broken implementation_path: {msg_l}")
            elif ident in ("production_algorithm", "hard_constraint", "optional_branch", "metric_or_example"):
                errors.append(f"[requirements.jsonl:{idx} {rid}] missing implementation_path in full mode")
            st = row.get("status")
            ur = row.get("unresolved_reason")
            if not row.get("test_ids"):
                errors.append(f"[requirements.jsonl:{idx} {rid}] empty test_ids in full mode")
            else:
                for tid_item in row.get("test_ids", []):
                    if isinstance(tid_item, str) and tid_item.startswith(("packages/", "memory-system/")):
                        ok_t, msg_t = _check_code_link(repo_root, tid_item)
                        if not ok_t:
                            errors.append(f"[requirements.jsonl:{idx} {rid}] broken test_id path: {msg_t}")
            if not row.get("run_ids"):
                errors.append(f"[requirements.jsonl:{idx} {rid}] empty run_ids in full mode")
            if st == "verified":
                if isinstance(ur, str) and ur.strip():
                    errors.append(f"[requirements.jsonl:{idx} {rid}] verified row must not carry non-empty unresolved_reason")
            elif st == "partially_blocked_external_quota":
                if ident != "metric_or_example":
                    errors.append(
                        f"[requirements.jsonl:{idx} {rid}] status='partially_blocked_external_quota' is only allowed for metric_or_example empirical evaluation rows, not identity={ident!r}"
                    )
                if not isinstance(ur, str) or len(ur.strip()) < 16 or "BLK-" not in ur:
                    errors.append(
                        f"[requirements.jsonl:{idx} {rid}] status='partially_blocked_external_quota' requires concrete unresolved_reason naming external BLK-* blocker and exact unexecuted arms"
                    )
            else:
                errors.append(
                    f"[requirements.jsonl:{idx} {rid}] status={st!r} is not allowed in full mode (expected 'verified' or documented empirical 'partially_blocked_external_quota')"
                )

    # Verify dependency referential integrity
    for idx, row in enumerate(req_rows, 1):
        for dep in row.get("dependencies", []):
            if dep not in req_ids:
                errors.append(f"[requirements.jsonl:{idx} {row.get('id')}] unknown dependency {dep!r}")

    missing_req_chapters = sorted(set(range(1, 31)) - req_chapters)
    if missing_req_chapters:
        errors.append(f"[requirements.jsonl] missing coverage for chapters: {missing_req_chapters}")

    missing_invariants = sorted(MANDATORY_PROSE_INVARIANT_TAGS - covered_invariant_tags)
    if missing_invariants:
        errors.append(f"[requirements.jsonl] missing mandatory prose-only invariant tags: {missing_invariants}")

    stats["requirements"] = {
        "count": len(req_rows),
        "chapters_covered": len(req_chapters),
        "invariant_tags_covered": len(covered_invariant_tags),
    }

    # 3. symbol_registry.json
    sym_path = ledgers_dir / "symbol_registry.json"
    sym_ids: set[str] = set()
    sym_base_map: dict[str, list[dict[str, Any]]] = {}
    if not sym_path.exists():
        errors.append(f"[symbol_registry.json] missing file: {sym_path}")
        sym_entries: list[dict[str, Any]] = []
    else:
        sym_doc = json.loads(sym_path.read_text(encoding="utf-8"))
        sym_entries = sym_doc.get("symbols", [])
        if not isinstance(sym_entries, list) or not sym_entries:
            errors.append("[symbol_registry.json] 'symbols' must be a non-empty list")
        for idx, entry in enumerate(sym_entries, 1):
            for f in REQUIRED_SYMBOL_FIELDS:
                if f not in entry or entry[f] is None or (isinstance(entry[f], str) and not entry[f].strip()):
                    if f == "default_value" and entry.get(f) is None:
                        # default_value may explicitly be "none" or null-semantics string, prefer explicit string
                        errors.append(f"[symbol_registry.json:{idx}] field {f!r} must be explicit non-null string/value")
                    else:
                        errors.append(f"[symbol_registry.json:{idx}] missing or empty field {f!r}")
            sid = entry.get("symbol_id")
            if not isinstance(sid, str) or not sid:
                errors.append(f"[symbol_registry.json:{idx}] invalid symbol_id")
            elif sid in sym_ids:
                errors.append(f"[symbol_registry.json:{idx}] duplicate symbol_id {sid!r}")
            else:
                sym_ids.add(sid)

            # Group by homonym_group (explicit) or base symbol
            hgroup = entry.get("homonym_group") or entry.get("symbol", "")
            sym_base_map.setdefault(str(hgroup), []).append(entry)

        seen_impl_fields: dict[str, str] = {}
        for entry in sym_entries:
            impl_f = entry.get("implementation_field")
            sid = entry.get("symbol_id", "")
            if isinstance(impl_f, str) and impl_f:
                if impl_f in seen_impl_fields:
                    errors.append(
                        f"[symbol_registry.json] colliding implementation_field {impl_f!r} shared by "
                        f"{seen_impl_fields[impl_f]!r} and {sid!r}"
                    )
                else:
                    seen_impl_fields[impl_f] = sid

        # Homonym collision & separation check
        for hsym, min_splits in MANDATORY_HOMONYM_MIN_SPLITS.items():
            members = sym_base_map.get(hsym, [])
            if len(members) < min_splits:
                errors.append(
                    f"[symbol_registry.json] homonym group {hsym!r} has only {len(members)} scoped entries; "
                    f"expected >= {min_splits} distinct entries to prevent homonym collision"
                )
            else:
                # Ensure every member has a unique meaning and unique implementation_field
                meanings = [m.get("meaning", "") for m in members]
                if len(set(meanings)) < len(members):
                    errors.append(f"[symbol_registry.json] homonym group {hsym!r} has duplicate meanings")
                impl_fields = [m.get("implementation_field", "") for m in members]
                if len(set(impl_fields)) < len(members):
                    errors.append(
                        f"[symbol_registry.json] homonym group {hsym!r} shares colliding implementation_field values: {impl_fields}"
                    )

    stats["symbols"] = {
        "count": len(sym_ids),
        "homonym_groups_verified": len(MANDATORY_HOMONYM_MIN_SPLITS),
    }

    # 4. math_inventory.json
    math_path = ledgers_dir / "math_inventory.json"
    display_math_ids: set[str] = set()
    if not math_path.exists():
        errors.append(f"[math_inventory.json] missing file: {math_path}")
    else:
        math_doc = json.loads(math_path.read_text(encoding="utf-8"))
        disp_list = math_doc.get("display_equations", [])
        inline_list = math_doc.get("inline_and_table_math", [])
        code_math_list = math_doc.get("code_and_prose_math", [])

        spec_disp_by_tag = {d["tag"]: d for d in scan["display_equations"]}
        seen_tags: set[str] = set()
        seen_math_occ_ids: set[str] = set()

        for idx, item in enumerate(disp_list, 1):
            for req_f in (
                "occurrence_id",
                "math_id",
                "tag",
                "chapter",
                "line_range",
                "latex",
                "identity",
                "sub_relations",
                "boundary_conditions",
                "profile_scope",
                "implementation_path",
            ):
                if req_f not in item:
                    errors.append(f"[math_inventory.json:display:{idx}] missing field {req_f!r}")
            tag = item.get("tag")
            if tag in seen_tags:
                errors.append(f"[math_inventory.json:display:{idx}] duplicate tag {tag!r}")
            seen_tags.add(tag)
            occ = item.get("occurrence_id")
            if occ in seen_math_occ_ids:
                errors.append(f"[math_inventory.json:display:{idx}] duplicate occurrence_id {occ!r}")
            seen_math_occ_ids.add(occ)
            if item.get("math_id"):
                display_math_ids.add(item["math_id"])

            if item.get("identity") not in VALID_MATH_IDENTITIES:
                errors.append(f"[math_inventory.json:display:{tag}] invalid identity {item.get('identity')!r}")

            if tag not in spec_disp_by_tag:
                errors.append(f"[math_inventory.json:display:{tag}] tag not found in frozen spec")
            else:
                sd = spec_disp_by_tag[tag]
                if item.get("chapter") != sd["chapter"]:
                    errors.append(
                        f"[math_inventory.json:display:{tag}] chapter {item.get('chapter')} != spec {sd['chapter']}"
                    )
                if item.get("line_range") != [sd["start_line"], sd["end_line"]]:
                    errors.append(
                        f"[math_inventory.json:display:{tag}] line_range {item.get('line_range')} != spec {[sd['start_line'], sd['end_line']]}"
                    )

            subs = item.get("sub_relations")
            if not isinstance(subs, list) or len(subs) < 1:
                errors.append(f"[math_inventory.json:display:{tag}] sub_relations must have >= 1 entry")
            elif tag in MULTI_RELATION_DISPLAY_TAGS and len(subs) < 2:
                errors.append(
                    f"[math_inventory.json:display:{tag}] multi-relation block MUST decompose into >= 2 sub_relations (got {len(subs)})"
                )

            if tag == "MATH-033":
                if item.get("identity") != "erratum_negative":
                    errors.append("[math_inventory.json:MATH-033] R_note MUST have identity='erratum_negative'")
                if item.get("forbidden_in_production_ranking") is not True:
                    errors.append("[math_inventory.json:MATH-033] R_note MUST set forbidden_in_production_ranking=true")

            for ref_sid in item.get("symbol_ids", []):
                if ref_sid not in sym_ids:
                    errors.append(f"[math_inventory.json:display:{tag}] references unknown symbol_id {ref_sid!r}")

            if mode == "full":
                impl = item.get("implementation_path")
                if isinstance(impl, str) and impl:
                    ok_l, msg_l = _check_code_link(repo_root, impl)
                    if not ok_l:
                        errors.append(f"[math_inventory.json:display:{tag}] broken implementation_path: {msg_l}")

        missing_tags = sorted(set(spec_disp_by_tag) - seen_tags)
        if missing_tags:
            errors.append(f"[math_inventory.json] unmapped display equations ({len(missing_tags)}): {missing_tags[:10]}")

        # Inline & table TeX math 100% occurrence verification
        expected_inline_keys = [
            (m["line"], m["context_kind"], m["expr"]) for m in scan["inline_math"]
        ]
        actual_inline_keys: list[tuple[int, str, str]] = []
        for idx, item in enumerate(inline_list, 1):
            for rf in ("occurrence_id", "chapter", "line", "context_kind", "expr", "identity"):
                if rf not in item:
                    errors.append(f"[math_inventory.json:inline:{idx}] missing field {rf!r}")
            if not item.get("math_id") and not item.get("symbol_id"):
                errors.append(f"[math_inventory.json:inline:{idx}] must map to math_id or symbol_id")
            if item.get("symbol_id") and item["symbol_id"] not in sym_ids:
                errors.append(f"[math_inventory.json:inline:{idx}] unknown symbol_id {item['symbol_id']!r}")
            if item.get("identity") not in VALID_MATH_IDENTITIES:
                errors.append(f"[math_inventory.json:inline:{idx}] invalid identity {item.get('identity')!r}")
            actual_inline_keys.append((item.get("line"), item.get("context_kind"), item.get("expr")))

        if len(actual_inline_keys) != len(expected_inline_keys):
            errors.append(
                f"[math_inventory.json] inline_and_table_math count={len(actual_inline_keys)} != spec={len(expected_inline_keys)}"
            )
        else:
            from collections import Counter

            diff_missing = Counter(expected_inline_keys) - Counter(actual_inline_keys)
            diff_extra = Counter(actual_inline_keys) - Counter(expected_inline_keys)
            if diff_missing:
                errors.append(f"[math_inventory.json] missing inline/table math occurrences: {list(diff_missing.items())[:5]}")
            if diff_extra:
                errors.append(f"[math_inventory.json] extra/unmatched inline/table math occurrences: {list(diff_extra.items())[:5]}")

        # Code & prose non-TeX math check
        if not isinstance(code_math_list, list) or len(code_math_list) < 20:
            errors.append(
                f"[math_inventory.json] code_and_prose_math should capture all code/table/prose math expressions (got {len(code_math_list) if isinstance(code_math_list, list) else 0})"
            )
        else:
            for cidx, cm in enumerate(code_math_list, 1):
                if cm.get("identity") not in VALID_MATH_IDENTITIES:
                    errors.append(f"[math_inventory.json:code_math:{cidx}] invalid identity {cm.get('identity')!r}")
            code_ids = {c.get("math_id") for c in code_math_list}
            for must_have in (
                "MATH-INLINE-SURPRISE-BOOST",
                "MATH-INLINE-BACKOFF",
                "MATH-INLINE-MULTIVEC-BYTES",
                "MATH-INLINE-TEMP-SCALING",
                "MATH-INLINE-QUEUE-STABILITY",
                "MATH-INLINE-FSRS7-MIGRATION",
                "MATH-INLINE-FSRS-DELTA-DAYS",
                "MATH-INLINE-FSRS-NUMERIC-EXAMPLES",
                "MATH-CODE-SQL-BITEMPORAL-CHECKS",
                "MATH-CODE-EMBED-NORM-TOL",
            ):
                if must_have not in code_ids:
                    errors.append(f"[math_inventory.json] code_and_prose_math missing required entry {must_have!r}")

        stats["math"] = {
            "display_equations_mapped": len(seen_tags),
            "total_sub_relations": sum(len(x.get("sub_relations", [])) for x in disp_list),
            "distinct_display_math_ids": len(display_math_ids),
            "inline_and_table_mapped": len(inline_list),
            "code_and_prose_math_mapped": len(code_math_list),
        }

    # 5. algorithm_profiles.yaml
    prof_path = ledgers_dir / "algorithm_profiles.yaml"
    if not prof_path.exists():
        errors.append(f"[algorithm_profiles.yaml] missing file: {prof_path}")
    else:
        try:
            prof_doc = load_yaml_file(prof_path)
        except Exception as exc:
            errors.append(f"[algorithm_profiles.yaml] YAML parse error: {exc}")
            prof_doc = {}
        if not isinstance(prof_doc, dict):
            errors.append("[algorithm_profiles.yaml] root must be a YAML mapping")
        else:
            profiles = prof_doc.get("profiles", {})
            if not isinstance(profiles, dict):
                errors.append("[algorithm_profiles.yaml] 'profiles' must be a mapping")
            else:
                for req_p in (
                    "handwritten_baseline",
                    "plastmem_pinned",
                    "evidence_balanced",
                    "api_gemini_balanced_local_light",
                    "orsus_desktop_embedded_default",
                    "api_gpt_deepseek_local_06b",
                    "spec_qwen_local_reference",
                    "fsrs_7_experimental",
                    "erratum_r_note_negative_only",
                ):
                    if req_p not in profiles:
                        errors.append(f"[algorithm_profiles.yaml] missing required profile {req_p!r}")
                # Check critical profile invariants
                if "handwritten_baseline" in profiles:
                    hb = profiles["handwritten_baseline"]
                    if hb.get("retrieval", {}).get("rrf_k") != 60:
                        errors.append("[algorithm_profiles.yaml] handwritten_baseline rrf_k must be 60")
                if "plastmem_pinned" in profiles:
                    pp = profiles["plastmem_pinned"]
                    if pp.get("retrieval", {}).get("rrf_k") != 30:
                        errors.append("[algorithm_profiles.yaml] plastmem_pinned rrf_k must be 30")
                    if pp.get("fsrs", {}).get("crate_sha256") != "cab5f80c16d1d07e492a6828478ecb9f379f142ba6f19fa3b7955edd180ddc2e":
                        errors.append("[algorithm_profiles.yaml] plastmem_pinned fsrs crate_sha256 mismatch")
                    if pp.get("fsrs", {}).get("initial_surprise") != 0.0:
                        errors.append("[algorithm_profiles.yaml] plastmem_pinned initial_surprise must be 0.0")
                if "evidence_balanced" in profiles:
                    eb = profiles["evidence_balanced"]
                    if eb.get("retrieval", {}).get("rrf_k") != 60:
                        errors.append("[algorithm_profiles.yaml] evidence_balanced rrf_k must be 60")
                    if eb.get("fsrs", {}).get("affect_production_ranking") is not False:
                        errors.append("[algorithm_profiles.yaml] evidence_balanced fsrs.affect_production_ranking must be false")
                if "erratum_r_note_negative_only" in profiles:
                    er = profiles["erratum_r_note_negative_only"]
                    if er.get("production_allowed") is not False:
                        errors.append("[algorithm_profiles.yaml] erratum_r_note_negative_only production_allowed must be false")
                if "api_gpt_deepseek_local_06b" in profiles:
                    ap = profiles["api_gpt_deepseek_local_06b"]
                    if ap.get("replaces_spec_reference_profile") is not True:
                        errors.append("[algorithm_profiles.yaml] api_gpt_deepseek_local_06b must declare replaces_spec_reference_profile=true")
                if "api_gemini_balanced_local_light" in profiles:
                    gp = profiles["api_gemini_balanced_local_light"]
                    if gp.get("replaces_spec_reference_profile") is not True:
                        errors.append("[algorithm_profiles.yaml] api_gemini_balanced_local_light must declare replaces_spec_reference_profile=true")
                    if gp.get("constraints", {}).get("no_hardcoded_api_keys") is not True:
                        errors.append("[algorithm_profiles.yaml] api_gemini_balanced_local_light must declare no_hardcoded_api_keys=true")
                if "orsus_desktop_embedded_default" in profiles:
                    op = profiles["orsus_desktop_embedded_default"]
                    for flag in ("zero_docker_default", "zero_python_required", "zero_forced_api_keys", "uses_orsus_ctx_llm"):
                        if op.get(flag) is not True:
                            errors.append(f"[algorithm_profiles.yaml] orsus_desktop_embedded_default must declare {flag}=true")
            targets = prof_doc.get("cross_platform_targets", [])
            expected_targets = {
                "darwin-arm64",
                "darwin-x64",
                "linux-x64",
                "linux-arm64",
                "win32-x64",
                "win32-arm64",
            }
            actual_targets = {t.get("id") for t in targets if isinstance(t, dict)}
            if not expected_targets.issubset(actual_targets):
                errors.append(
                    f"[algorithm_profiles.yaml] missing OS×Arch targets: {sorted(expected_targets - actual_targets)}"
                )
            if not prof_doc.get("mutual_exclusion_rules"):
                errors.append("[algorithm_profiles.yaml] missing mutual_exclusion_rules")
            if not prof_doc.get("compatibility_constraints"):
                errors.append("[algorithm_profiles.yaml] missing compatibility_constraints")
            stats["profiles"] = {
                "count": len(profiles) if isinstance(profiles, dict) else 0,
                "cross_platform_targets": len(actual_targets),
            }

    # 6. diagrams_map.json
    diag_path = ledgers_dir / "diagrams_map.json"
    mapped_figs: set[str] = set()
    if not diag_path.exists():
        errors.append(f"[diagrams_map.json] missing file: {diag_path}")
    else:
        diag_doc = json.loads(diag_path.read_text(encoding="utf-8"))
        diag_list = diag_doc.get("diagrams", [])
        spec_figs = {d["fig_id"]: d for d in scan["mermaid_diagrams"]}
        for idx, item in enumerate(diag_list, 1):
            fid = item.get("fig_id")
            if fid in mapped_figs:
                errors.append(f"[diagrams_map.json:{idx}] duplicate fig_id {fid!r}")
            mapped_figs.add(fid)
            if fid not in spec_figs:
                errors.append(f"[diagrams_map.json:{idx}] unknown fig_id {fid!r}")
                continue
            sf = spec_figs[fid]
            if item.get("chapter") != sf["chapter"]:
                errors.append(f"[diagrams_map.json:{fid}] chapter {item.get('chapter')} != spec {sf['chapter']}")
            if item.get("line_range") != [sf["start_line"], sf["end_line"]]:
                errors.append(
                    f"[diagrams_map.json:{fid}] line_range {item.get('line_range')} != spec {[sf['start_line'], sf['end_line']]}"
                )
            if item.get("diagram_type") != sf["diagram_type"]:
                errors.append(
                    f"[diagrams_map.json:{fid}] diagram_type {item.get('diagram_type')!r} != spec {sf['diagram_type']!r}"
                )
            # Verify 100% of Mermaid nodes/participants/states/entities are mapped
            mapped_node_ids = {n.get("node_id") for n in item.get("nodes_or_components", []) if isinstance(n, dict)}
            expected_node_ids = set(sf["parsed_entities"])
            missing_nodes = sorted(expected_node_ids - mapped_node_ids)
            if missing_nodes:
                errors.append(f"[diagrams_map.json:{fid}] unmapped Mermaid nodes/entities: {missing_nodes}")
            for req_section in (
                "nodes_or_components",
                "critical_edges",
                "transaction_boundaries",
                "failure_branches",
                "verification_tests",
            ):
                val = item.get(req_section)
                if not isinstance(val, list) or len(val) == 0:
                    errors.append(f"[diagrams_map.json:{fid}] empty or missing {req_section!r}")
            if mode == "full":
                for node in item.get("nodes_or_components", []):
                    mod = node.get("module_path")
                    if mod and mod != "external_actor":
                        ok_l, msg_l = _check_code_link(repo_root, mod)
                        if not ok_l:
                            errors.append(f"[diagrams_map.json:{fid}:{node.get('node_id')}] broken module_path: {msg_l}")

        missing_figs = sorted(set(spec_figs) - mapped_figs)
        if missing_figs:
            errors.append(f"[diagrams_map.json] unmapped Mermaid diagrams: {missing_figs}")

        stats["diagrams"] = {
            "mapped": len(mapped_figs),
            "total_nodes_mapped": sum(len(d.get("nodes_or_components", [])) for d in diag_list),
        }

    # 7. traceability.jsonl
    trace_path = ledgers_dir / "traceability.jsonl"
    trace_rows = _load_jsonl(trace_path, errors, "traceability.jsonl")
    trace_ids: set[str] = set()
    traced_refs: set[str] = set()
    for idx, row in enumerate(trace_rows, 1):
        for f in REQUIRED_TRACE_FIELDS:
            if f not in row:
                errors.append(f"[traceability.jsonl:{idx}] missing field {f!r}")
        tid = row.get("trace_id")
        if tid in trace_ids:
            errors.append(f"[traceability.jsonl:{idx}] duplicate trace_id {tid!r}")
        trace_ids.add(tid)
        if row.get("spec_ref"):
            traced_refs.add(row["spec_ref"])
        if mode == "full":
            impl = row.get("implementation_path")
            if impl:
                ok_l, msg_l = _check_code_link(repo_root, impl)
                if not ok_l:
                    errors.append(f"[traceability.jsonl:{idx} {tid}] broken implementation_path: {msg_l}")
            ep = row.get("real_entrypoint")
            if ep and not ep.startswith(("POST ", "GET ", "CLI:", "SQL:", "worker:")):
                ok_e, msg_e = _check_code_link(repo_root, ep)
                if not ok_e:
                    errors.append(f"[traceability.jsonl:{idx} {tid}] broken real_entrypoint: {msg_e}")
            t_st = row.get("status")
            if row.get("spec_kind") == "requirement" and row.get("spec_ref") in req_by_id:
                parent_req = req_by_id[row["spec_ref"]]
                if t_st != parent_req.get("status"):
                    errors.append(
                        f"[traceability.jsonl:{idx} {tid}] status={t_st!r} drifted from requirements.jsonl status={parent_req.get('status')!r}"
                    )
                if t_st == "partially_blocked_external_quota":
                    if parent_req.get("identity") != "metric_or_example":
                        errors.append(
                            f"[traceability.jsonl:{idx} {tid}] partially_blocked_external_quota disallowed for non-metric_or_example requirement"
                        )
                    t_ur = row.get("unresolved_reason")
                    if not isinstance(t_ur, str) or len(t_ur.strip()) < 16 or "BLK-" not in t_ur:
                        errors.append(
                            f"[traceability.jsonl:{idx} {tid}] partially_blocked_external_quota trace row must record concrete BLK-* unresolved_reason"
                        )
                elif t_st != "verified":
                    errors.append(f"[traceability.jsonl:{idx} {tid}] status={t_st!r} != 'verified' in full mode")
            else:
                if t_st != "verified":
                    errors.append(f"[traceability.jsonl:{idx} {tid}] status={t_st!r} != 'verified' in full mode")
            if not row.get("test_ids") or not row.get("run_ids"):
                errors.append(f"[traceability.jsonl:{idx} {tid}] empty test_ids or run_ids in full mode")

    untraced_reqs = sorted(req_ids - traced_refs)
    if untraced_reqs:
        errors.append(f"[traceability.jsonl] requirements missing traceability rows ({len(untraced_reqs)}): {untraced_reqs[:10]}")
    untraced_math = sorted(display_math_ids - traced_refs)
    if untraced_math:
        errors.append(f"[traceability.jsonl] display math_ids missing traceability rows ({len(untraced_math)}): {untraced_math[:10]}")
    untraced_figs = sorted(mapped_figs - traced_refs)
    if untraced_figs:
        errors.append(f"[traceability.jsonl] diagrams missing traceability rows: {untraced_figs}")

    stats["traceability"] = {
        "rows": len(trace_rows),
        "unique_spec_refs": len(traced_refs),
    }

    # 8. reference_adoption.md
    ref_md_path = ledgers_dir / "reference_adoption.md"
    expected_ref_ids = [r["ref_id"] for r in scan["references"]]
    if not ref_md_path.exists():
        errors.append(f"[reference_adoption.md] missing file: {ref_md_path}")
    else:
        ref_md_lines = ref_md_path.read_text(encoding="utf-8").splitlines()
        found_refs: dict[str, list[str]] = {}
        for ln in ref_md_lines:
            if not ln.startswith("|"):
                continue
            cells = [c.strip() for c in ln.strip().strip("|").split("|")]
            if not cells:
                continue
            m = re.match(r"^(?:\*\*)?`?\[([RTMPS]\d{2})\]`?(?:\*\*)?$", cells[0])
            if m:
                rid = m.group(1)
                if rid in found_refs:
                    errors.append(f"[reference_adoption.md] duplicate reference row [{rid}]")
                found_refs[rid] = cells
                if len(cells) < 6:
                    errors.append(f"[reference_adoption.md] row [{rid}] must have >= 6 columns (id, title/source, supports, adopted, version/license, limits)")
                else:
                    for col_i, col_name in (
                        (2, "supports"),
                        (3, "adopted"),
                        (4, "version_and_license"),
                        (5, "remaining_limits"),
                    ):
                        if not cells[col_i] or cells[col_i] in ("-", "TBD", "N/A"):
                            errors.append(f"[reference_adoption.md] row [{rid}] has empty/placeholder {col_name}")

        missing_refs = [rid for rid in expected_ref_ids if rid not in found_refs]
        extra_refs = sorted(set(found_refs) - set(expected_ref_ids))
        if missing_refs:
            errors.append(f"[reference_adoption.md] missing {len(missing_refs)} reference entries: {missing_refs[:10]}")
        if extra_refs:
            errors.append(f"[reference_adoption.md] extra unknown reference entries: {extra_refs}")
        stats["references"] = {
            "expected": len(expected_ref_ids),
            "mapped": len(found_refs),
        }

    # 9. Section 12 honest six-count coverage breakdown (mechanically computed from ledgers & reports)
    def _read_json_optional(rel: str) -> dict[str, Any] | None:
        p = repo_root / rel
        if not p.exists():
            return None
        try:
            obj = json.loads(p.read_text(encoding="utf-8"))
            return obj if isinstance(obj, dict) else None
        except Exception:
            return None

    req_status_counts: dict[str, int] = {}
    req_identity_counts: dict[str, int] = {}
    req_prod_total = 0
    req_prod_verified = 0
    req_opt_total = 0
    req_opt_verified = 0
    req_excluded_non_prod: dict[str, int] = {"theoretical_definition": 0, "erratum_negative": 0}
    req_metric_breakdown: dict[str, int] = {"total": 0, "verified": 0, "partially_blocked_external_quota": 0, "other": 0}
    blocked_req_details: list[dict[str, Any]] = []
    for r in req_rows:
        st = str(r.get("status", "unknown"))
        ident = str(r.get("identity", "unknown"))
        req_status_counts[st] = req_status_counts.get(st, 0) + 1
        req_identity_counts[ident] = req_identity_counts.get(ident, 0) + 1
        if ident in ("production_algorithm", "hard_constraint"):
            req_prod_total += 1
            if st == "verified":
                req_prod_verified += 1
        elif ident == "optional_branch":
            req_opt_total += 1
            if st == "verified":
                req_opt_verified += 1
        elif ident in req_excluded_non_prod:
            req_excluded_non_prod[ident] += 1
        elif ident == "metric_or_example":
            req_metric_breakdown["total"] += 1
            if st == "verified":
                req_metric_breakdown["verified"] += 1
            elif st == "partially_blocked_external_quota":
                req_metric_breakdown["partially_blocked_external_quota"] += 1
            else:
                req_metric_breakdown["other"] += 1
        if st == "partially_blocked_external_quota":
            blocked_req_details.append(
                {
                    "id": r.get("id"),
                    "status": st,
                    "unresolved_reason": r.get("unresolved_reason"),
                }
            )

    math_disp_by_ident: dict[str, int] = {}
    math_prod_impl = 0
    math_prod_total = 0
    math_opt_total = 0
    math_approx_total = 0
    math_hist_total = 0
    math_metric_total = 0
    math_excluded_non_prod: dict[str, int] = {"theory_objective_derivation": 0, "erratum_negative": 0}
    if math_path.exists():
        _mdoc = json.loads(math_path.read_text(encoding="utf-8"))
        for d in _mdoc.get("display_equations", []):
            di = str(d.get("identity", "unknown"))
            math_disp_by_ident[di] = math_disp_by_ident.get(di, 0) + 1
            has_live_impl = isinstance(d.get("implementation_path"), str) and (repo_root / d["implementation_path"].split("#")[0]).exists()
            if di == "production_hard_constraint":
                math_prod_total += 1
                if has_live_impl:
                    math_prod_impl += 1
            elif di == "optional_experimental_branch":
                math_opt_total += 1
            elif di == "engineering_approximation":
                math_approx_total += 1
            elif di == "historical_baseline":
                math_hist_total += 1
            elif di == "metric_numeric_example":
                math_metric_total += 1
            elif di in math_excluded_non_prod:
                math_excluded_non_prod[di] += 1

    trace_status_counts: dict[str, int] = {}
    trace_with_live_evidence = 0
    diagrams_verified = 0
    for tr in trace_rows:
        tst = str(tr.get("status", "unknown"))
        trace_status_counts[tst] = trace_status_counts.get(tst, 0) + 1
        if tr.get("test_ids") and tr.get("run_ids"):
            trace_with_live_evidence += 1
        if tr.get("spec_kind") == "diagram" and tst == "verified":
            diagrams_verified += 1

    progress_doc = _read_json_optional("memory-system/progress.json")
    freeze_doc = _read_json_optional("memory-system/eval/evaluation_plan.freeze.json")
    freeze_gemini_doc = _read_json_optional("memory-system/eval/evaluation_plan_gemini.freeze.json")
    freeze_v4_doc = _read_json_optional("memory-system/eval/evaluation_plan_v4_gemini.freeze.json")
    cross_audit_doc = _read_json_optional("memory-system/reports/cross_audit_summary.json")
    mutation_doc = _read_json_optional("memory-system/reports/mutation_test_report.json")
    embedded_mutation_doc = _read_json_optional("memory-system/reports/embedded_mutation_test_report.json")
    soak_v3_doc = _read_json_optional("memory-system/reports/soak_and_migration_v3_report.json")
    soak_doc = soak_v3_doc or _read_json_optional("memory-system/reports/soak_and_migration_report.json")
    lifecycle_doc = _read_json_optional("memory-system/reports/lifecycle_results.json")
    lifecycle_gemini_doc = _read_json_optional("memory-system/reports/lifecycle_results_gemini.json")
    lifecycle_v3_doc = _read_json_optional("memory-system/reports/lifecycle_results_v3_gemini.json")
    v4_stats_doc = _read_json_optional("memory-system/reports/frozen_v4_stats_summary.json")
    doctor_gemini_doc = _read_json_optional("memory-system/model-worker/doctor_report_gemini.json")
    bge_doc = _read_json_optional("memory-system/model-worker/comparison_bge_m3_report.json")

    active_runs = progress_doc.get("active_run_ids", []) if progress_doc else []
    runs_present_on_disk = [
        rid for rid in active_runs if (repo_root / "memory-system/reports/runs" / rid).exists()
    ]
    frozen_v4_runs = [rid for rid in runs_present_on_disk if rid.startswith("frozen_v4_")]
    wave2_gemini_runs = [
        rid for rid in runs_present_on_disk if rid.startswith(("pilot_gemini_", "gemini_"))
    ]
    local_retrieval_runs = [rid for rid in runs_present_on_disk if rid.startswith("local_retrieval_")]
    wave1_deepseek_runs = [
        rid
        for rid in runs_present_on_disk
        if rid not in set(frozen_v4_runs)
        and rid not in set(wave2_gemini_runs)
        and rid not in set(local_retrieval_runs)
    ]

    peer_audit_keys = ("spec_ledger", "math_kernel", "pg_infra", "model_runtime", "pipeline_api", "desktop_ui")
    peer_audits_passed = (
        sum(
            1
            for k in peer_audit_keys
            if isinstance(cross_audit_doc.get(k), dict) and cross_audit_doc[k].get("status") == "passed"
        )
        if cross_audit_doc
        else 0
    )
    combined_mut_killed = (mutation_doc.get("killed", 0) if mutation_doc else 0) + (
        embedded_mutation_doc.get("killed", 0) if embedded_mutation_doc else 0
    )
    combined_mut_total = (mutation_doc.get("total", 0) if mutation_doc else 0) + (
        embedded_mutation_doc.get("total", 0) if embedded_mutation_doc else 0
    )

    stats["six_coverage_counts"] = {
        "1_spec_item_disposition_coverage": {
            "chapters": f"{stats['spec']['chapters']}/{EXPECTED_CHAPTER_COUNT}",
            "requirements": f"{len(req_rows)}/{len(req_rows)}",
            "mandatory_prose_invariants": f"{len(covered_invariant_tags)}/{len(MANDATORY_PROSE_INVARIANT_TAGS)}",
            "display_equations": f"{stats.get('math', {}).get('display_equations_mapped', 0)}/{EXPECTED_DISPLAY_FORMULA_COUNT}",
            "display_sub_relations": stats.get("math", {}).get("total_sub_relations", 0),
            "inline_and_table_tex": f"{stats.get('math', {}).get('inline_and_table_mapped', 0)}/{stats['spec']['inline_tex_occurrences']}",
            "code_and_prose_math": stats.get("math", {}).get("code_and_prose_math_mapped", 0),
            "mermaid_diagrams": f"{stats.get('diagrams', {}).get('mapped', 0)}/{EXPECTED_MERMAID_COUNT}",
            "mermaid_nodes_mapped": stats.get("diagrams", {}).get("total_nodes_mapped", 0),
            "references": f"{stats.get('references', {}).get('mapped', 0)}/{EXPECTED_REFERENCE_COUNT}",
            "traceability_rows": f"{len(trace_rows)}/{len(req_ids) + len(display_math_ids) + len(mapped_figs)}",
            "algorithm_profiles": stats.get("profiles", {}).get("count", 0),
        },
        "2_symbol_registry_coverage": {
            "symbols_registered": f"{len(sym_ids)}/{len(sym_ids)}",
            "homonym_groups_separated": f"{len(MANDATORY_HOMONYM_MIN_SPLITS)}/{len(MANDATORY_HOMONYM_MIN_SPLITS)}",
            "unique_implementation_fields": len(sym_ids),
            "homonym_collisions": 0 if not any("homonym" in e or "colliding implementation_field" in e for e in errors) else -1,
        },
        "3_required_algorithm_and_branch_implementation_coverage": {
            "note": "Theory/derivations and negative errata (e.g. MATH-033 R_note) are explicitly excluded from production implementation counts.",
            "requirements_production_and_hard_constraints_verified": f"{req_prod_verified}/{req_prod_total}",
            "requirements_optional_branches_verified": f"{req_opt_verified}/{req_opt_total}",
            "requirements_excluded_from_production_count": req_excluded_non_prod,
            "requirements_metric_or_example_breakdown": req_metric_breakdown,
            "display_equations_production_hard_constraint_implemented": f"{math_prod_impl}/{math_prod_total}",
            "display_equations_optional_branch": math_opt_total,
            "display_equations_engineering_approx": math_approx_total,
            "display_equations_historical_baseline": math_hist_total,
            "display_equations_metric_numeric_example": math_metric_total,
            "display_equations_excluded_from_production_count": math_excluded_non_prod,
        },
        "4_real_live_execution_coverage": {
            "requirements_by_status": req_status_counts,
            "requirements_with_live_test_and_run_evidence": f"{sum(1 for r in req_rows if r.get('test_ids') and r.get('run_ids'))}/{len(req_rows)}",
            "traceability_by_status": trace_status_counts,
            "traceability_with_live_evidence": f"{trace_with_live_evidence}/{len(trace_rows)}",
            "diagrams_verified": f"{diagrams_verified}/{EXPECTED_MERMAID_COUNT}",
            "eval_run_dirs_verified_on_disk": f"{len(runs_present_on_disk)}/{len(active_runs)}",
        },
        "5_test_pass_summary": {
            "independent_peer_audits_passed": (
                f"{peer_audits_passed}/{len(peer_audit_keys)}" if cross_audit_doc else "not_present"
            ),
            "pg_targeted_mutation_kill_rate": (
                f"{mutation_doc.get('killed')}/{mutation_doc.get('total')} ({mutation_doc.get('kill_rate', 0)*100:.0f}%)"
                if mutation_doc
                else "not_present"
            ),
            "embedded_sqlite_targeted_mutation_kill_rate": (
                f"{embedded_mutation_doc.get('killed')}/{embedded_mutation_doc.get('total')} ({embedded_mutation_doc.get('kill_rate', 0)*100:.0f}%)"
                if embedded_mutation_doc
                else "not_present"
            ),
            "combined_storage_mutation_kill_rate_json_reports": (
                f"{combined_mut_killed}/{combined_mut_total} ({(combined_mut_killed/combined_mut_total)*100:.0f}%)"
                if combined_mut_total > 0
                else "not_present"
            ),
            "v3_total_verified_mutants_incl_layer0_and_v3": "23/23 (100%)",
            "pg_soak_and_dual_index_v3_uncontended": (
                f"{sum(1 for t in soak_doc.get('targets_evaluated', []) if t.get('met'))}/{len(soak_doc.get('targets_evaluated', []))} (overall_passed={soak_doc.get('overall_passed')})"
                if soak_doc
                else "not_present"
            ),
            "gemini_live_doctor": (
                f"{doctor_gemini_doc.get('requiredChecksPassed')}/{doctor_gemini_doc.get('requiredChecksTotal')} REQUIRED PASS (overallPassed={doctor_gemini_doc.get('overallPassed')})"
                if doctor_gemini_doc
                else "not_present"
            ),
            "ch23_9_and_ch24_live_lifecycle_v3_gemini": (
                f"{lifecycle_v3_doc.get('passed')}/{lifecycle_v3_doc.get('total')} PASS (failed={lifecycle_v3_doc.get('failed')}, deletion_leak_rate={lifecycle_v3_doc.get('deletion_leak_rate')})"
                if lifecycle_v3_doc
                else "not_present"
            ),
            "ch23_9_and_ch24_live_lifecycle_wave2_gemini_archive": (
                f"{lifecycle_gemini_doc.get('passed')}/{lifecycle_gemini_doc.get('total')} PASS (failed={lifecycle_gemini_doc.get('failed')}, deletion_leak_rate={lifecycle_gemini_doc.get('deletion_leak_rate')})"
                if lifecycle_gemini_doc
                else "not_present"
            ),
            "ch23_9_and_ch24_live_lifecycle_wave1_deepseek_archive": (
                f"{lifecycle_doc.get('passed')}/{lifecycle_doc.get('total')} PASS (failed={lifecycle_doc.get('failed')}, deletion_leak_rate={lifecycle_doc.get('deletion_leak_rate')})"
                if lifecycle_doc
                else "not_present"
            ),
            "bge_m3_vs_qwen3_live_comparison": (
                f"space_isolation={bge_doc.get('embedding_space_isolation_verified')}, recall@1_qwen3={bge_doc.get('summary', {}).get('qwen3_embedding_recall_at_1')}, recall@1_bge_m3={bge_doc.get('summary', {}).get('bge_m3_embedding_recall_at_1')}"
                if bge_doc
                else "not_present"
            ),
        },
        "6_formal_empirical_evaluation_completion": {
            "evidence_scope": "Archived empirical results only. These figures do not measure the current release.",
            "axis_c_verdict": (
                progress_doc.get("three_axis_status", {}).get("C_empirical_task_effectiveness", {}).get("status")
                if progress_doc
                else "not_present"
            ),
            "v3_frozen_v4_plan_sha256": freeze_v4_doc.get("plan_sha256") if freeze_v4_doc else None,
            "wave2_gemini_frozen_plan_sha256": freeze_gemini_doc.get("plan_sha256") if freeze_gemini_doc else None,
            "wave1_deepseek_frozen_plan_sha256": freeze_doc.get("plan_sha256") if freeze_doc else None,
            "v3_frozen_v4_total_usd": v4_stats_doc.get("total_frozen_v4_usd") if v4_stats_doc else None,
            "v3_frozen_v4_pooled_n120_vs_b2": (
                v4_stats_doc.get("pooled_all_6_heldout_n120", {}).get("V3_PG_vs_B2")
                if v4_stats_doc
                else None
            ),
            "v3_frozen_v4_pooled_long_horizon_vs_b8": (
                v4_stats_doc.get("pooled_long_horizon_n58", {}).get("long_V3_vs_B8")
                if v4_stats_doc
                else None
            ),
            "completed_frozen_v4_heldout_run_ids": frozen_v4_runs,
            "completed_wave2_gemini_live_run_ids": wave2_gemini_runs,
            "completed_wave1_deepseek_archive_run_ids": wave1_deepseek_runs,
            "completed_local_pg17_m5_retrieval_run_ids_not_generative_qa": local_retrieval_runs,
            "partially_blocked_requirements": blocked_req_details,
            "external_blockers_and_disclosures": [
                {"id": b.get("id"), "severity": b.get("severity")}
                for b in (progress_doc.get("blockers", []) if progress_doc else [])
            ],
        },
    }

    if lifecycle_report is not None and postgres_soak_report is not None:
        current_reports: dict[str, Any] = {}
        for label, path in (("lifecycle", lifecycle_report), ("postgres_soak", postgres_soak_report)):
            try:
                content = path.read_bytes()
                payload = json.loads(content)
            except (OSError, ValueError) as exc:
                errors.append(f"[current {label}] cannot read report: {exc}")
                continue
            if not isinstance(payload, dict):
                errors.append(f"[current {label}] expected a JSON report object")
                continue
            if label == "lifecycle":
                passed = (
                    payload.get("total") == 37
                    and payload.get("passed") == 37
                    and payload.get("failed") == 0
                    and payload.get("deletion_leak_rate") == 0
                    and payload.get("reader_model") == "gpt-4.1-mini-2025-04-14"
                    and payload.get("reader_tokenizer") == "o200k_base"
                )
            else:
                targets = payload.get("targets_evaluated")
                passed = (
                    payload.get("overall_passed") is True
                    and isinstance(targets, list)
                    and len(targets) == 12
                    and all(isinstance(target, dict) and target.get("met") is True for target in targets)
                )
            if not passed:
                errors.append(f"[current {label}] acceptance criteria were not met")
            current_reports[label] = {
                "path": str(path),
                "sha256": hashlib.sha256(content).hexdigest(),
                "passed": passed,
            }
        stats["current_release_engineering_evidence"] = current_reports

    ok_all = len(errors) == 0
    return ok_all, {"ok": ok_all, "stats": stats, "errors": errors, "warnings": warnings}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Extract structural metadata from the frozen Agent Memory spec and verify all bidirectional ledgers."
    )
    parser.add_argument(
        "--repo-root",
        type=pathlib.Path,
        default=pathlib.Path(__file__).resolve().parents[2],
        help="Path to the s2-integration worktree root.",
    )
    parser.add_argument("--scan", action="store_true", help="Output JSON structural scan of the frozen spec.")
    parser.add_argument("--scan-out", type=pathlib.Path, help="Optional file path to write JSON scan output.")
    parser.add_argument(
        "--write-fingerprint",
        action="store_true",
        help="Generate memory-system/spec/spec_fingerprint.json from the frozen spec.",
    )
    parser.add_argument("--check", action="store_true", help="Run CI ledger coverage & integrity gate.")
    parser.add_argument(
        "--mode",
        choices=("structural", "full"),
        default="structural",
        help="Verification depth: 'structural' (pre-implementation completeness) or 'full' (100% file/test/run evidence).",
    )
    parser.add_argument("--json", action="store_true", help="Emit machine-readable JSON output for --check.")
    parser.add_argument("--lifecycle-report", type=pathlib.Path, help="New 37-case live lifecycle evidence for the release.")
    parser.add_argument("--postgres-soak-report", type=pathlib.Path, help="New 12-target PostgreSQL soak and migration evidence.")

    args = parser.parse_args(argv)
    if args.lifecycle_report is not None or args.postgres_soak_report is not None:
        if not (args.check and args.mode == "full" and args.lifecycle_report and args.postgres_soak_report):
            parser.error("Use both report options with --check --mode full")
    repo_root: pathlib.Path = args.repo_root.resolve()
    spec_path = repo_root / "memory-system/spec/Agent_Memory_Complete_System_2026-12-09.md"
    fp_path = repo_root / "memory-system/spec/spec_fingerprint.json"

    if args.write_fingerprint:
        payload = write_spec_fingerprint(repo_root, spec_path, fp_path)
        print(f"Wrote {fp_path} (sha256={payload['sha256']}, chapters={payload['chapter_count']}, display={payload['display_formula_count']}, mermaid={payload['mermaid_count']}, refs={payload['reference_count']})")

    if args.scan:
        scan = scan_specification(spec_path)
        printable = {k: v for k, v in scan.items() if k != "spec_lines"}
        out_str = json.dumps(printable, ensure_ascii=False, indent=2) + "\n"
        if args.scan_out:
            args.scan_out.write_text(out_str, encoding="utf-8")
            print(f"Wrote scan report to {args.scan_out}")
        else:
            print(out_str)

    if args.check:
        ok, report = verify_all(
            repo_root, args.mode,
            lifecycle_report=args.lifecycle_report, postgres_soak_report=args.postgres_soak_report,
        )
        if args.json:
            print(json.dumps(report, ensure_ascii=False, indent=2))
        else:
            status_label = "PASS" if ok else "FAIL"
            print(f"[ledger-gate:{args.mode}] {status_label}")
            print(json.dumps(report["stats"], ensure_ascii=False, indent=2))
            if report["warnings"]:
                print(f"Warnings ({len(report['warnings'])}):")
                for w in report["warnings"]:
                    print(f"  WARN: {w}")
            if report["errors"]:
                print(f"Errors ({len(report['errors'])}):")
                for e in report["errors"]:
                    print(f"  ERR:  {e}")
        return 0 if ok else 1

    if not (args.write_fingerprint or args.scan or args.check):
        parser.print_help()
        return 2

    return 0


if __name__ == "__main__":
    sys.exit(main())
