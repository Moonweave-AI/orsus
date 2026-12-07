---
kind: upgrade-guide
description: "The ptc-runtime-python plugin no longer defaults `pythonBin` to `python3`; without it the interpreter comes from uv-managed CPython 3.12 and a missing one fails plugin load."
---

# `ptc-runtime-python` resolves its interpreter through uv

English | [中文](guide.zh.md)

## Change

`@moonweaveai/cantilune-experimental-ptc-runtime-python` used to run `python3` from `PATH` when `pythonBin` was omitted. It now has no default: the interpreter is the uv-managed CPython 3.12 path that `uv python find --system --managed-python --no-project --no-config --no-python-downloads 3.12` reports, and neither the system `python3` nor a workspace virtual environment is used. When `uv` is missing or reports no managed CPython 3.12, the plugin fails at load with `PythonInterpreterUnavailableError`, which names `uv python install 3.12`. An explicit `pythonBin` is validated as before.

Anyone who loads the plugin without `pythonBin` is affected, including hosts, CI jobs, and test runs that relied on `python3`.

## Migration

1. Install [uv](https://docs.astral.sh/uv/) on every machine that loads the plugin.
2. Run `uv python install 3.12`.
3. Alternatively, set `pythonBin` in the plugin `config` of `cordis.yml` to a CPython 3.10 or newer executable.
4. CI jobs that load the plugin run both commands before tests.
5. Confirm by running `uv python find --system --managed-python --no-project --no-config --no-python-downloads 3.12` and starting the host: the plugin loads without `PythonInterpreterUnavailableError`.
