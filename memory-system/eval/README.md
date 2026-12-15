# Orsus Memory evaluation

English | [中文](README.zh.md)

## Summary

The [evaluation runner](runner/eval_runner.py) scores causal question answering across isolated memory conditions. The [validation manifest](datasets/v2_val_splits_manifest.json) fixes the six validation samples by cluster ID, question ID, source digest, and question text digest.

## Table of contents

- [Validation](#validation-run)
- [Frozen runs](#frozen-run-options)

<a id="validation-run"></a>

## Validation

V8 public validation uses the [bound six-suite protocol](v8-validation-protocol.md) and the [receipt-backed coverage report](runner/v8_validation_report.py). Full and its two native read controls share one registered run ID per suite and each independent comparator has its own run ID. V8-specific options validate the study and executable digests before the reader or judge can run.

Select `--split val --allow-unfrozen-pilot` and use a unique `--run-id`. The runner verifies the complete manifest-selected sample before applying optional `--max-items` and `--max-contexts` caps. The source files bundle public benchmark splits together. Validation decodes the allowlisted JSON records and converts only allowlisted Parquet question and answer values into Python objects.

<a id="frozen-run-options"></a>

## Frozen runs

V8 held-out evaluation uses the [single-shot V8 release driver](v8-frozen-release.md). It binds the final runtime to completed public validation and claims the release before opening final inputs.

Held-out runs require `--split held_out_test` and an explicit `--plan-freeze` that records every requested condition. The [freeze tool](freeze_plan.py) writes the condition IDs alongside the plan digest. The runner accepts `--resume` for an incomplete run with matching settings and preserves completed reports.
