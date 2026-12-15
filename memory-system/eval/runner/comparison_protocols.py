"""Secondary rubric scoring for the same answers used in the strict evaluation."""

from __future__ import annotations

import json
import re
import string
from dataclasses import dataclass
from typing import Any

from datasets_loader import EvalQuestion

MAB_SCORER_SOURCE = (
    "https://github.com/HUST-AI-HYZ/MemoryAgentBench/blob/"
    "538026089d1a8a8eff05121d0db89b388f360eba/utils/eval_other_utils.py"
)
LOCOMO_CATEGORIES = ("1:multi_hop", "2:temporal", "3:open_domain", "4:single_hop")
LME_CATEGORIES = (
    "single-session-user",
    "single-session-assistant",
    "multi-session",
    "temporal-reasoning",
    "knowledge-update",
    "single-session-preference",
    "abstention",
)


@dataclass(frozen=True)
class ComparisonProtocol:
    suite: str
    categories: tuple[str, ...]
    excluded_categories: tuple[str, ...]
    provider: str
    model: str
    votes: int
    max_tokens: int
    result_format: str
    source: str
    references: tuple[dict[str, Any], ...]

    def category(self, question: EvalQuestion) -> str:
        """Use the upstream abstention rubric for LongMemEval's tagged examples."""
        if self.suite == "longmemeval_s" and question.must_abstain:
            return "abstention"
        return question.task_type


_EVERMEMOS_CODE = "https://github.com/EverMind-AI/EverMemOS/blob/15e2cecef306710b9f12844677640cf2783129db/benchmarks"
_HINDSIGHT_AMB_CODE = "https://github.com/vectorize-io/agent-memory-benchmark/blob/d0c47a0b5d84e06ffe4df0ebba1bee13d04c04b1/src/memory_bench/dataset/locomo.py"
_MASTRA_CODE = "https://github.com/mastra-ai/mastra/blob/ca8e304799a2d75b4e0369117e34c79957e21fcd/explorations/longmemeval/src/evaluation/longmemeval-metric.ts"
_LME_CODE = "https://github.com/xiaowu0162/LongMemEval/blob/9e0b455f4ef0e2ab8f2e582289761153549043fc/src/evaluation/evaluate_qa.py"

COMPARISON_PROTOCOLS = {
    "evermemos-locomo": ComparisonProtocol(
        "locomo", LOCOMO_CATEGORIES, ("5:adversarial",), "openai", "gpt-4o-mini", 3, 128, "label",
        f"{_EVERMEMOS_CODE}/adapters/locomo.py",
        (
            {
                "system": "EverMemOS (ACL paper)",
                "score_percent": 93.05,
                "reader_model": "gpt-4.1-mini",
                "judge_model": "gpt-4o-mini and two auxiliary models",
                "aggregation": "mean across the three judgments",
                "n_questions": 1540,
                "source": "https://aclanthology.org/2026.acl-long.2125.pdf",
            },
        ),
    ),
    "hindsight-amb-locomo": ComparisonProtocol(
        "locomo", LOCOMO_CATEGORIES, ("5:adversarial",), "gemini", "gemini-2.5-flash-lite", 1, 128, "correct",
        _HINDSIGHT_AMB_CODE,
        (
            {
                "system": "Hindsight v0.4.19 (Agent Memory Benchmark)",
                "score_percent": 92.0,
                "reader_model": "gemini-3.1-pro-preview",
                "judge_model": "gemini-2.5-flash-lite",
                "n_questions": 1540,
                "source": "https://hindsight.ai/oss/blog/2026/03/23/agent-memory-benchmark",
            },
            {
                "system": "Hindsight (paper)",
                "score_percent": 89.61,
                "reader_model": "Gemini-3 Pro",
                "judge_model": None,
                "source": "https://arxiv.org/html/2512.12818v1#S7.SS5",
            },
        ),
    ),
    "mastra-longmemeval": ComparisonProtocol(
        "longmemeval_s", LME_CATEGORIES, (), "openai", "gpt-4o", 1, 32, "yes-mastra", _MASTRA_CODE,
        tuple(
            {
                "system": "Mastra Observational Memory",
                "score_percent": score,
                "reader_model": reader,
                "judge_model": "gpt-4o",
                "source": "https://mastra.ai/research/observational-memory",
            }
            for reader, score in (("gpt-4o", 84.23), ("gpt-5-mini", 94.87))
        ),
    ),
    "zep-longmemeval": ComparisonProtocol(
        "longmemeval_s", LME_CATEGORIES, (), "openai", "gpt-4o-2024-08-06", 1, 10, "yes-official", _LME_CODE,
        tuple(
            {
                "system": "Zep",
                "score_percent": score,
                "reader_model": reader,
                "judge_model": "gpt-4o (paper; snapshot unspecified)",
                "source": "https://arxiv.org/html/2501.13956v1#S4.SS3",
            }
            for reader, score in (("gpt-4o-mini", 63.8), ("gpt-4o", 71.2))
        ),
    ),
}

_CONTAINS_RUBRIC = (
    "Accept an answer that addresses the same topic as the reference, even with extra detail. "
    "For temporal questions, accept the same date or period expressed in different formats or as an equivalent relative date."
)
_STANDARD_RUBRIC = (
    "Accept an answer containing the complete correct answer, an equivalent statement, or every intermediate result "
    "needed to derive the correct answer. Reject answers containing only a subset of the required information."
)
_LME_RUBRICS = {
    "single-session-user": _STANDARD_RUBRIC,
    "single-session-assistant": _STANDARD_RUBRIC,
    "multi-session": _STANDARD_RUBRIC,
    "temporal-reasoning": (
        _STANDARD_RUBRIC + " Allow a difference of one in counts of days, weeks, months, or similar time units."
    ),
    "knowledge-update": (
        "Accept when the response contains the required updated answer. Additional prior information is allowed "
        "if the required updated answer is present."
    ),
    "single-session-preference": (
        "Accept if the response accurately recalls and applies the user's personal information. The response "
        "may satisfy only part of the personalization rubric."
    ),
    "abstention": (
        "Accept if the response identifies that the question cannot be answered. It may cite missing information "
        "or indicate that recorded information addresses something other than what was asked."
    ),
}


def comparison_prompt(protocol: ComparisonProtocol, question: EvalQuestion, answer: str) -> tuple[str, str]:
    """Render the referenced grading criteria with label-only output."""
    fields = f"Question: {question.question}\nReference: {question.gold_answer}\nAnswer: {answer}"
    if protocol.result_format == "label":
        return (
            "You grade answers against the supplied reference.",
            f'{_CONTAINS_RUBRIC}\n\n{fields}\nReturn only JSON with label set to "CORRECT" or "WRONG".',
        )
    if protocol.result_format == "correct":
        uncertainty = " Accept refusal when the reference indicates that the information was never supplied."
        return "", f'{_CONTAINS_RUBRIC}{uncertainty}\n\n{fields}\nReturn only JSON with a boolean "correct".'
    return "", f"{_LME_RUBRICS[protocol.category(question)]}\n\n{fields}\nReply yes or no only."


def parse_comparison_vote(protocol: ComparisonProtocol, content: str) -> bool | None:
    """Return a binary vote or None when the judge sent no usable verdict."""
    response = content.strip().lower() if protocol.result_format.startswith("yes-") else content.strip()
    if not response:
        return None
    if protocol.result_format == "yes-mastra":
        return response == "yes" or response.startswith("yes.")
    if protocol.result_format == "yes-official":
        return "yes" in response
    try:
        value = json.loads(response)
    except json.JSONDecodeError:
        return None
    if not isinstance(value, dict):
        return None
    if protocol.result_format == "correct":
        verdict = value.get("correct")
        return verdict if isinstance(verdict, bool) else None
    label = value.get("label")
    if isinstance(label, str) and label.strip().upper() in ("CORRECT", "WRONG"):
        return label.strip().upper() == "CORRECT"
    return None


def memoryagentbench_native_grade(question: EvalQuestion, answer: str) -> dict[str, str | float] | None:
    """Score the supplied gold aliases with the upstream subset's deterministic metric."""
    source = str(question.metadata.get("source", "")).lower()
    raw_gold = question.metadata.get("raw_answers")
    aliases = (
        [item for entry in raw_gold for item in (entry if isinstance(entry, list) else [entry])]
        if isinstance(raw_gold, list)
        else [raw_gold]
    )
    valid_aliases = [alias for alias in aliases if isinstance(alias, str) and alias.strip()]
    if not valid_aliases:
        return None
    if source.startswith("eventqa"):
        found = all(alias.lower() in answer.lower() for alias in valid_aliases)
        return {"metric": "eventqa_recall", "score": float(found)}
    if not source.startswith(("factconsolidation", "ruler_qa")):
        return None
    def normalize(text: str) -> str:
        no_punctuation = text.lower().translate(str.maketrans("", "", string.punctuation))
        return " ".join(re.sub(r"\b(a|an|the)\b", " ", no_punctuation).split())

    normalized_aliases = [value for alias in valid_aliases if (value := normalize(alias))]
    if not normalized_aliases:
        return None
    prediction = normalize(answer)
    return {"metric": "substring_exact_match", "score": float(any(value in prediction for value in normalized_aliases))}
