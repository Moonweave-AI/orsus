# AGENTS.md — GitHub Actions

Orsus runs four workflows with zero mandatory repository secrets. Release Desktop builds on the organization's self-hosted runners unless told otherwise; the other three use standard GitHub-hosted runners:

1. **[CI](workflows/ci.yml)**: Runs on pull requests, pushes to `main`, and manual dispatch using `ubuntu-24.04` and `windows-2025` runners (`static`, `build-and-pack`, `unit-linux`, `python-and-services`, and `windows-smoke`). `unit-linux` divides the test files among four runners. `python-and-services` runs the issue-management, approval-policy, feed-auth, and Python SDK tests.
2. **[Release Desktop](workflows/release-desktop.yml)**: Runs on SemVer `v*` tags and manual dispatch in three stages: `preflight` validates tag-to-manifest version alignment and builds/packs the shared core once into `orsus-core-build`, `build` fans out across the 6 OS × CPU targets with `--prebuilt-core --fast-smoke`, and `release` verifies all 14 installers/archives, writes `SHA256SUMS.txt`, attests build artifacts, and publishes the GitHub Release. Its page starts with `release-notes/<tag>.md` when that file exists.
3. **[Environment Images](workflows/environment-images.yml)**: Runs when environment-image, computer-use environment, or SSH helper sources change, and on manual dispatch: `build-native` builds the images per platform and `merge-and-verify` merges the multi-arch indexes, verifies the catalog, and runs the workstation end-to-end test. Images go to a loopback registry unless a manual run sets `push_to_registry`.
4. **[Memory Release Matrix](workflows/memory-release-matrix.yml)**: Runs when memory, Desktop, or release workflow sources change: `build-core` builds the memory and Desktop artifacts once and `smoke-matrix` runs the packaged memory smoke on each platform.

## Machines of Release Desktop

The `runners` input of a manual run, then the repository variable `ORSUS_RUNNERS`, then a line `Release-Runners=github` in the message of the tagged commit, then `self-hosted` decides where a release is built. `github` selects the GitHub-hosted machines for every job. A comma-separated list of target IDs, such as `linux-arm64,macos-x64`, sends only those targets to GitHub. A line `Release-Self-Hosted=macos-arm64` in that message, with one or more target IDs, keeps the named targets on their self-hosted runners while the other choices stay as they are. `windows-arm64` always uses `windows-11-arm`, because packaging starts the programs it packs and the self-hosted Windows runner has an x64 processor.

Each target runs on the runner with its own label (`macos-arm64`, `macos-x64`, `windows-x64`, `linux-x64`, `linux-arm64`); shared jobs and both computer images use `linux-x64`. The Linux runners need an Ubuntu 24.04 image, and the x64 one also needs a Docker daemon. The Windows runner needs PowerShell 7, the Visual Studio C++ tools with a Windows SDK, and Strawberry Perl. [Runner Check](workflows/runner-check.yml) reports what each runner has.

A self-hosted machine belongs to a person: jobs report missing settings and tools instead of changing them, keep Rust in the runner's own tool folder, and upload no package cache. Never give a job that a pull request can start a self-hosted label, because this repository is public.

Run every `run:` step on Windows runners (`windows-*`) under native `pwsh`. Keep shared build and staging entrypoints in Node scripts (`apps/desktop/scripts/core-build-archive.mjs` and `apps/desktop/scripts/stage-release-artifacts.mjs`) rather than shell-specific inline code.
