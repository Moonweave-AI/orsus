#!/usr/bin/env python3
"""Run one minimal-agent turn through the bundled Python SDK runtime."""

from __future__ import annotations

import argparse
import os
from pathlib import Path

from cantilune import CantiluneHarness


def main() -> None:
    """Parse one task and print the agent's final response."""
    parser = argparse.ArgumentParser()
    configured_home = os.environ.get("CANTILUNE_HOME", "").strip() or os.environ.get("DSH_HOME", "").strip()
    parser.add_argument("prompt", help="Task for the minimal agent")
    parser.add_argument("--workspace", type=Path, default=Path.cwd())
    parser.add_argument(
        "--cantilune-home",
        "--dsh-home",
        dest="cantilune_home",
        type=Path,
        default=Path(configured_home) if configured_home else None,
    )
    parser.add_argument("--profile", default="sdk-minimal")
    parser.add_argument("--session-id")
    parser.add_argument("--provider", default="cantilune-official")
    parser.add_argument(
        "--model",
        default=os.environ.get("CANTILUNE_MODEL") or os.environ.get("DSH_MODEL", "deepseek-flash"),
    )
    parser.add_argument("--max-tokens", type=int)
    args = parser.parse_args()
    if args.cantilune_home is None:
        parser.error("--cantilune-home or a non-empty CANTILUNE_HOME (or DSH_HOME) is required")

    workspace = args.workspace.resolve()
    cantilune_home = args.cantilune_home.resolve()
    with CantiluneHarness(
        provider=args.provider,
        model=args.model,
        max_tokens=args.max_tokens,
        cwd=str(workspace),
        cantilune_home=str(cantilune_home),
        profile=args.profile,
    ) as harness:
        result = harness.run(args.prompt, session_id=args.session_id)
    print(result.final_response)


if __name__ == "__main__":
    main()
