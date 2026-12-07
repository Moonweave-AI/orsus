# AGENTS.md — GitHub Actions

Orsus runs two standard GitHub-hosted workflows with zero mandatory repository secrets:

1. **[CI](workflows/ci.yml)**: Runs on pull requests, pushes to `main`, and manual dispatch using `ubuntu-24.04` and `windows-2025` runners (`static`, `build-and-pack`, `unit-linux`, and `windows-smoke`).
2. **[Release Desktop](workflows/release-desktop.yml)**: Runs on SemVer `v*` tags and manual dispatch in three stages: `preflight` validates tag-to-manifest version alignment and builds/packs the shared core once into `orsus-core-build`, `build` fans out across all 6 native OS × CPU runners (`macos-15`, `macos-15-intel`, `windows-2025`, `windows-11-arm`, `ubuntu-24.04`, `ubuntu-24.04-arm`) with `--prebuilt-core --fast-smoke`, and `release` verifies all 14 installers/archives, writes `SHA256SUMS.txt`, attests build artifacts, and publishes the GitHub Release.

Run every `run:` step on Windows runners (`windows-*`) under native `pwsh`. Keep shared build and staging entrypoints in Node scripts (`apps/desktop/scripts/core-build-archive.mjs` and `apps/desktop/scripts/stage-release-artifacts.mjs`) rather than shell-specific inline code.
