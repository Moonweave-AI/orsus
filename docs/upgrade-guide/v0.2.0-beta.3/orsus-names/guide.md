---
kind: upgrade-guide
description: "Remaining `dsh` and `Dsh` names in plugin settings, exports, environment variables, skills, and saved addresses become `orsus` and `Orsus`."
---

# Remaining DSH names become Orsus

English | [中文](guide.zh.md)

## Change

These changes affect profile patches, plugins, SDK callers, and scripts that use an earlier name.

- The `dshHome` setting of `attachment-local`, `credentials-local`, `shell-env`, `skill-filesystem`, and `subagent-orsus-sdk` is `orsusHome`, and `dshBin` of `subagent-orsus-sdk` is `orsusBin`. Profile patches with the earlier keys keep working; code that passes a configuration directly must use the new keys.
- The TypeScript SDK's launch options `dshBin` and `dshHome` are `orsusBin` and `orsusHome`. The Python SDK accepts both spellings.
- `subagent-orsus-sdk` uses the provider name `orsus-sdk` instead of `dsh-sdk` unless `providerName` is set.
- TypeScript exports named `Dsh…`, `dsh…`, or `…Dsh…` use `Orsus` or `orsus`, for example `resolveOrsusHome`, `orsusHomePath`, `OrsusManifest`, and `getOrsusRuntimeVersion`. In profile patches, `!!js` expressions can still call `dshHomePath`.
- Skills shipped with this repository are named `orsus-…`.
- The macOS helper reads `ORSUS_CUA_HEADLESS` but not `DSH_CUA_HEADLESS`.
- Session references are written as `orsus-session:` and sidebar contents as `orsus-resource://`.
- Deleted files of a Space move to `.orsus-trash`.
- The persistent terminal prompt is `orsus> `.
- The OpenTelemetry span `dsh.agent.step` and the attributes `dsh.turn.*`, `dsh.step.*`, and `dsh.tool.*` start with `orsus.`.

Earlier releases' data stays readable: browser preferences and drafts under `dsh.*`, sign-in cookies, `dsh-session:` and `dsh-resource://` addresses, `dsh://` links, files in `.dsh-trash`, project skills in `.dsh/skills`, homes at `~/.dsh`, and the variables `DSH_HOME`, `DSH_AGENTS_HOME`, and `DSH_API_KEY`. Plugin manifests may still declare `dsh` and `engines.dsh`.

## Migration

1. In code that registers these plugins, rename `dshHome` to `orsusHome` and `dshBin` to `orsusBin`. Do the same in `cordis.patch.yml` and overlays when you next edit them.
2. To continue delegated Sessions created by an earlier release, set `providerName: dsh-sdk` in the `subagent-orsus-sdk` configuration.
3. In plugins and SDK callers, rename the imported symbols. Run your type check: each remaining earlier name is reported as a missing export.
4. In scripts, rename `DSH_CUA_HEADLESS`. In prompts and automation, replace `dsh-…` skill names with `orsus-…`, and match the terminal prompt `orsus> `. In dashboards and alerts, query the `orsus.` span and attribute names.
5. To confirm, start the profile once and check that your Sessions, credentials, and skills are listed.
