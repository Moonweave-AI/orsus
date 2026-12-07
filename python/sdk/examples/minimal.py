#!/usr/bin/env python3
"""Run one minimal-agent turn through the bundled Python SDK runtime."""

from __future__ import annotations

import argparse
import os
from pathlib import Path

from orsus import OrsusHarness


def main() -> None:
    """Parse one task and print the agent's final response."""
    parser = argparse.ArgumentParser()
    configured_home = os.environ.get("ORSUS_HOME", "").strip() or os.environ.get("ORSUS_HOME", "").strip()
    parser.add_argument("prompt", help="Task for the minimal agent")
    parser.add_argument("--workspace", type=Path, default=Path.cwd())
    parser.add_argument(
        "--orsus-home",
        "--dsh-home",
        dest="orsus_home",
        type=Path,
        default=Path(configured_home) if configured_home else None,
    )
    parser.add_argument("--profile", default="sdk-minimal")
    parser.add_argument("--session-id")
    parser.add_argument("--provider", default="orsus-official")
    parser.add_argument(
        "--model",
        default=os.environ.get("ORSUS_MODEL") or os.environ.get("ORSUS_MODEL", "deepseek-flash"),
    )
    parser.add_argument("--max-tokens", type=int)
    args = parser.parse_args()
    if args.orsus_home is None:
        parser.error("--orsus-home or a non-empty ORSUS_HOME (or ORSUS_HOME) is required")

    workspace = args.workspace.resolve()
    orsus_home = args.orsus_home.resolve()
    with OrsusHarness(
        provider=args.provider,
        model=args.model,
        max_tokens=args.max_tokens,
        cwd=str(workspace),
        orsus_home=str(orsus_home),
        profile=args.profile,
    ) as harness:
        result = harness.run(args.prompt, session_id=args.session_id)
    print(result.final_response)


if __name__ == "__main__":
    main()
