---
description: "Reuse Computer Use application and window objects with authorized, logged platform operations."
kind: "package-library"
---

# @moonweaveai/orsus-cua

English | [中文](README.zh.md)

## Summary

During a live turn, the user can allow all apps for that turn and helper. Ending the turn or revoking access invalidates the grant. OS access, protected actions and other tools keep their own checks.

Inspect applications, retain window objects across PTC calls, and send actions through the normal tool pipeline. Platform providers supply native execution; this library owns the object API, request validation, application consent, and image admission. The external PTC runtime owns variable persistence.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the [macOS provider](../cua-macos/README.md) or register the Windows or Linux Host driver for the local platform. External PTC hosts import `connectCua` from `@moonweaveai/orsus-cua/bridge` and supply the current `tools.cua` binding. Windows and Linux helper identities allow task-scoped consent. Inspect `getCapabilities` for the active driver’s methods.

The shared `cua` tool resolves an executable provider for the Agent’s current environment. When an isolated desktop lacks one, the call fails with `COMPUTER_ENV_UNSUPPORTED`. The native backend checks the binding again after approval and on replay. Its routine tools stay available when another provider owns the shared tool.

`waitForNode` bounds the initial tree read and every poll under one deadline. A timeout ends observation. Replay retries a stale target before dispatch, stops on an unknown input outcome or a failed post-action read, and preserves both scroll deltas. Re-record older scroll steps that lack direction and distance.

Use App methods for a single-window task. `getApp` reads initial accessibility state; `getWindows` and `getWindow` select an explicit window when needed. Re-reading one app/window scope replaces its element indices without invalidating another window's snapshot. Keyboard input follows the application's focus. Invalid request arguments reject before dispatch with a readable method, parameter and requirement.

Observation methods emit and return their result. Use `void await app.getAXState()` for one visible copy, or use `emit:false` and print the returned text once. Screenshots return `CuaScreenshot` with `bytes`, `mimeType`, `pixelWidth`, `pixelHeight`, and `windowId`. The image sink receives the same object. Use its MIME type when selecting a file extension or declaring an image; the format can be PNG, JPEG, WebP, or GIF. Each screenshot enters the attachment pipeline once; `emit:false` only suppresses the object sink.

`tools.cua` returns operation values directly. Screenshot values retain the encoded image Base64 and add a durable `attachment` reference for the tool renderer; model content contains coordinate metadata and one image, without the encoded bytes. Before capture, the tool requires an attachment store and a resolved model route; when that model cannot read pictures, a configured model that can is used until the turn ends, and the result says so. Only a provider without a reported fault and with a stored credential, where its profile names one, is borrowed; if it then fails with a sign-in, balance or "not found" error, one other provider is tried, and after that the job works from window text. Admission and storage failures reject the call. The object bridge preserves the screenshot bytes and validated metadata without uploading or emitting the same image again.

Application consent precedes launch, observation, capture, and input. Task access belongs to the selected instance; saved grants require platform-verified executable identity. Revocation closes affected Agent connections, so their old objects require fresh selection. No input is replayed after cancellation, timeout, or reconnect.

“Always allow” is offered when the application has a lasting identity. macOS uses the executable path and its signing requirement. Windows uses the real executable path with its valid Authenticode signer, otherwise with the file’s SHA-256, and the package family name for Store apps under `WindowsApps` or `SystemApps`. Linux uses the Flatpak or Snap application id, otherwise the real path with the SHA-256. A file that cannot be read, or that other accounts can replace, is allowed for the running process only. Shells, terminals, script and language hosts, Electron run with another app, and the Windows Explorer and Store frame windows are never allowed lastingly, whatever their signature. The person takes a decision back under Settings › Computer use › Apps agents may control.

After “Deny”, the question returns only when a person writes in the conversation that was asked: the owner of the Host, or the person whose request led to the refusal. Messages from agents, schedules, webhooks and redelivered chat messages do not count.

A helper that cannot run says why: `HELPER_CONSTRAINED` when Windows restricts PowerShell to Constrained Language Mode, `HELPER_BLOCKED` when the process ends before its first reply. Neither is a missing permission.

Actions return `dispatched:true, verified:false`; read fresh state to verify the result. Coordinate actions default to pixels in the latest returned screenshot; `relative: true` accepts integers from 0 to 1000 after a successful window or display observation. The Host resolves attachment normalization and the selected model route’s image projection before returning the screenshot, then converts input to native window or display points. Resizing invalidates the screenshot mapping; `SCREENSHOT_REQUIRED` requires a new screenshot for absolute coordinates. Resizing rejects old coordinates with `WINDOW_CHANGED`; movement alone preserves window-local coordinates.

The calls of one model reply run in order before the model sees any result. After a call of any method except `metadata` methods fails, `CuaLookAgainGate` refuses the `pointer-move` and `input` calls after it with `LOOK_AGAIN_REQUIRED`, without dispatching them, until the Agent's next model reply starts. It gates only model-direct calls inside a reply it saw start: `run_code` sub-dispatches, whose program reads each result before its next call, and calls made outside a model reply are never refused. The `cua` tools of this package, the environment desktop, and the Host screen run every call through the gate, and their guidance includes `CUA_BURST_GUIDANCE`: send predictable steps as several calls in one reply and end with a screenshot.

`getCapabilities` reports `fullDisplay: boolean`. When `fullDisplay` is `true`, `screenshot`, `click`, `drag`, `scroll`, `typeText`, and `pressKey` accept display-scoped parameters without an `appHandle`, keeping `relative: true` integer thousandths; when `fullDisplay` is `false`, display-scoped calls reject with `FULL_DISPLAY_UNSUPPORTED`. Input methods (`click`, `typeText`, `pressKey`, `setValue`, `paste`, `drag`, `performSecondaryAction`) accept an optional `intent` (`send`, `submit`, `delete`, `publish`, `pay`, `none`) stripped before native wire dispatch. `annotate` draws numbered overlay marks with labels via `cua/activity`, dispatches no OS input, and echoes `marks`. Every input action and `annotate` attaches replayable step-frame metadata (`marks`, `tier`, `intent`, `frameAttachmentId`) via `output.presentationMeta` onto persisted `tool/result` and `tool/ptc-dispatch` events while keeping model-visible text clean. Before every OS input dispatch, the executor runs the `cua/before-action` Cordis waterfall (`CuaBeforeAction` → `CuaBeforeActionResult`), defaulting to `{ kind: 'allow' }`, throwing `NativeError` on `refuse`, routing `ask` through `ctx.approval` (failing closed when unavailable or rejected), and re-inspecting `action.reinspect` after `'allowed-once'` so an approval whose window, control, content, or bounds changed fails with `ACTION_TARGET_CHANGED` without sending input.

With `ctx.memoryEngine` enabled, `cua_compile_skill` and `ctx.cuaSkillStore.compileRoutine` save the current Agent’s verified steps, session reference and environment fingerprint as a `cua_procedure.v1` candidate. It belongs to the bound Agent or the unbound Session. It stays out of the local skill catalog and `persistDir`. Approve the routine in Memory before replay. Without Memory, compilation registers local skills and uses `~/.orsus/skills` by default.

`cua_replay_skill` looks up a name or procedure ID directly, checks the active revision is approved and verified, and refuses incompatible OS, architecture or application identities with `ENVIRONMENT_FINGERPRINT_MISMATCH`. A paused or retired procedure cannot replay. Each input runs through `enforceCuaBeforeAction` and stops immediately on refusal or denied approval. Replay records support or counterexamples against the active procedure in its original scope.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Shared execution and platform ownership</summary>

The provider calls [installCua](src/index.ts) with its prepared helper, connection factory, and guidance. [NativeClient](src/native-client.ts) owns request correlation, byte limits, cancellation acknowledgement, and failure settlement. The platform connector owns startup and connection cleanup. The shared executor retains one connection per Agent and joins in-flight image writes during disposal.

[The operation schema](src/protocol.ts) is the authority for model parameters and separately declared Host-only fields.

`CUA_METHOD_EFFECTS` in `protocol.ts` assigns every model-submittable method one effect: `metadata` (`getCapabilities`, `annotate`), `observe` (`listApps`, `findApps`, `getState`, `listWindows`, `screenshot`), `launch` (`getApp`), `focus` (`activate`, `show`), `pointer-move` (`hover`, `scroll`), or `input` (`click`, `drag`, `typeText`, `pressKey`, `paste`, `setValue`, `performSecondaryAction`, `selectText`). A method without an effect fails to compile. `cuaAttestedEffect` derives the `read`/`write` effect attestation from it (`metadata` and `observe` read, every other method and any unknown method write), and `validateCuaArguments` checks tool arguments against the operation schema and answers a message that names the valid methods, a likely intended method, or the parameters a method takes. Native implementations enforce target identity, window geometry, resource limits, and operating-system access at execution. No invariant companion is published because this library has no separately projected registry or durable state.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [macOS provider](../cua-macos/README.md)
- [Object interfaces](src/types.ts)

-----

<a id="model-experience"></a>
## Model Experience

### Authorized application operations

#### What the model sees

Platform providers mount the shared `cua` tool and supply operating instructions. Calls and observations use the same app/window interface and enter normal Session history. Platform guidance is documented by the [macOS provider](../cua-macos/README.md#model-experience).

#### Token effect

Operation results and admitted images add model input. Retained JavaScript objects are not serialized into prompts. Duplicate caller printing can repeat observation text.

#### KV Cache effect

Results append to history. Retaining objects does not rewrite previous messages; changing the mounted tools or guidance can change the request prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Windows uses UI Automation, window messages and PrintWindow. Linux uses AT-SPI and X11 or Wayland. X11 coordinate operations can move the system pointer. Wayland requires an active application window and accessibility targets for clicks. Its screen-region capture can include overlapping windows. Driver tests use fixtures. Native behavior requires validation on each target desktop.
- Persistent variables do not reserve an application across a sequence of operations. Other Agents and the user can change its state. Hover and observations do not restore the previous pointer position; [continuous interaction](../../../.agents/notes/implemented/architecture/2026-10-13-cua-continuous-hover.md) uses no cross-call ownership.
- The package stays in `experimental` until Windows support and platform validation permit promotion to the `computer-use` group.

-----

<a id="dev-note"></a>
### Dev Note

None.
