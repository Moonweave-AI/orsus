---
name: prepare-submission
description: Run manuscript preflight verification (latex-claim-consistency, latex-compile-log, venue style, page limits, visual checks) and stage a clean arXiv/GitHub/HuggingFace/OpenReview/Zenodo release package behind human-approved publish gates. Use when preparing a paper or artifact for submission or public release.
---

# Prepare a Submission

## Objective

Verify that a manuscript compiles cleanly to venue requirements with zero unlinked numbers, undefined citations, or leftover LaTeX comments, assemble a reproducible release bundle, and stop at explicit human approval before any external publication or foreign-repository pull request.

## Workflow

1. **Compile and check the TeX transcript.**
   - Compile with `latexmk -pdf -interaction=nonstopmode` (or `tectonic`) inside the environment.
   - Run `ctx.aiResearchPack.verifyManuscript()` invoking both `latex-claim-consistency` and `latex-compile-log` with the target venue's `requiredStyleFiles`, `maxPages`, and `overfullBoundPt`.
   - Fix every `UNDEFINED_CITATION`, `UNDEFINED_REFERENCE`, `MISSING_GLYPH`, `OVERFULL_BOX`, `TOO_MANY_PAGES`, `STYLE_FILE_NOT_LOADED`, `LITERAL_NUMBER`, or `RETRACTED_CLAIM` finding until the manuscript verifier pass rate reaches `minManuscriptPassRate`.

2. **Visually inspect every rendered page.**
   - Render each PDF page with `ctx.render` (`pdf-page`) and inspect figures, equations, margins, and table clipping with `look` or independent reviewer subagents.

3. **Assemble clean submission artifacts.**
   - For arXiv: flatten `\input` files, include the compiled `.bbl`, include only referenced figures, strip all `%` comments, and verify a clean compile in the arXiv-compatible TeX Live environment.
   - For code/model/dataset artifacts: include `pixi.toml` / lockfiles, reproduction scripts, license, model/dataset cards, and an RO-Crate export from `ctx.evidence`.

4. **Respect human-approved `publish` gates.**
   - Every release upload (arXiv, Hugging Face Hub, OpenReview, Zenodo, GitHub Release) and every pull request or push to a repository outside `ownedRepositories` is classified as `publish` by `ctx.autonomy` and requires explicit human approval.
   - Stage the package via `campaign` (`action: 'package'`) and present the verification summary and artifact manifest to the human reviewer; never bypass approval prompts.
