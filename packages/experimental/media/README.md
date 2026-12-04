---
description: "Provider-backed image and speech generation service ctx.media with the image_generate, image_edit and speech_synthesize tools."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-media

English | [中文](README.zh.md)

## Summary

Provides `ctx.media`: `generateImage`, `editImage`, `upscale` and `synthesizeSpeech` over one configured provider, and the model tools `image_generate`, `image_edit` and `speech_synthesize`. Providers declare their models, sizes, formats, per-unit prices and moderation behavior and register through `ctx.media.registerProvider()`. This package ships no vendor adapter; its `./replay` subpath holds a deterministic provider for tests and keyless snapshots.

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

### When to choose it

Choose this package when an agent should make or edit images, upscale them, or speak text, and the deployment pays for it through a provider it names. Mount it with a provider plugin; without one every call fails with `MEDIA_PROVIDER_NOT_CONFIGURED`.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-media'
  config:
    provider: my-provider
    maxJobCostUsd: 0.5
    refuseNamedPersons: ['Ada Example']
```

| Field | Default | Meaning |
|---|---|---|
| `provider` | required | Id of the registered provider that serves every call. A missing or blank value fails the load. |
| `models` | `{}` | Model id per operation (`generateImage`, `editImage`, `upscale`, `synthesizeSpeech`). An absent operation takes the first model of the provider that serves it. |
| `maxCount` | 4 | Most images one call may request, 1 to 16. |
| `maxTextChars` | 4000 | Longest prompt, style or speech text in characters, up to 100000. |
| `maxJobCostUsd` | 1 | Highest estimated cost of one call in US dollars. A dearer call is refused before the provider runs. |
| `refuseNamedPersons` | `[]` | Names of private persons the deployment will not depict. A prompt or speech text that contains a name is refused. |

The plugin needs `storageDomain`, `attachments` and `tools`. Unknown keys, an unknown `models` key, an empty model id and an empty refused name fail at load. Mount `@moonweaveai/dsh-experimental-autonomy` to gate the tools by action class; mount `@moonweaveai/dsh-experimental-budget` to charge resident Sessions.

### Service

```ts
import type { Context } from '@moonweaveai/cordis'
import '@moonweaveai/dsh-experimental-media'

declare const ctx: Context
declare const signal: AbortSignal

const result = await ctx.media.generateImage({ prompt: 'a lighthouse at dusk', count: 2 }, { signal })
// result.images[n].attachment is a durable ImageAttachmentRef; result.costMicros is in millionths of a US dollar.
```

| Method | Returns |
|---|---|
| `resolve(request)` | Binds a request to the configured provider and model, fills defaults, validates, and prices it. Nothing runs and nothing is stored. |
| `generateImage({ prompt, size?, count?, style?, references?, format? }, call)` | `ImageJobResult`: stored images with `jobId`, `provider`, `model`, `units` and `costMicros`. |
| `editImage({ image, mask?, prompt, references?, format? }, call)` | `ImageJobResult`. |
| `upscale({ image, factor, format? }, call)` | `ImageJobResult`. |
| `synthesizeSpeech({ text, voice?, format? }, call)` | `SpeechJobResult`: a stored audio file. |
| `registerProvider(provider)` | A disposer. Fails with `MEDIA_INVALID_PROVIDER` when a model lists an operation without a method or a price. |
| `job(id)`, `imageByAttachmentId(id, sessionId?)`, `spendMicros(sessionId)` | Stored job records, images this service made, and the spend of one Session. |

`call` is `{ signal, session? }`. Every failure is a `MediaError` with a stable `code`: `MEDIA_PROVIDER_REFUSED` (with `reason` `policy` or `provider`), `MEDIA_PROVIDER_NOT_CONFIGURED`, `MEDIA_INVALID_PROVIDER`, `MEDIA_UNSUPPORTED`, `MEDIA_INVALID_REQUEST`, `MEDIA_BUDGET_REFUSED`, `MEDIA_PROVIDER_FAILED`, `MEDIA_STORAGE_FAILED` and `MEDIA_NOT_FOUND`. Messages carry no credential value and no Host path.

### Writing a provider

A provider is `{ id, models, ...methods }`. Each `MediaModel` declares `operations`, `sizes`, `formats`, `voices`, `factors`, `maxReferences`, `prices` and `moderation` (`refuses`, `filters` or `none`). Image prices are per output image and speech prices are per 1000 characters, in micros. A provider that refuses a request throws `MediaError('MEDIA_PROVIDER_REFUSED', message, 'provider')`; any other thrown error is reported as `MEDIA_PROVIDER_FAILED` and logged. An output may carry `c2pa`, a C2PA manifest store that the service keeps verbatim as a file attachment next to the image. Credentials stay with the provider package and are never read from this config.

### Test provider

`@moonweaveai/dsh-experimental-media/replay` is a plugin that registers a deterministic provider (`replay` by default) with a PNG image model and a WAV speech model. `refusePrompts` makes it refuse matching prompts and `c2pa: true` makes every output carry a manifest. It makes no network or model call. Use it only in tests and keyless snapshot sessions.

<a id="understand-the-implementation"></a>
## Understand the implementation

**Resolution.** `resolve()` is the only place that defaults. It selects the provider named in config, then the model for the operation, then fills `size`, `count`, `format`, `voice` from the model and checks them against the model's declared values and the config limits. Only after it succeeds does a job id exist.

**Call order.** Policy first: a prompt that names a refused person is refused before any provider call, and the refusal is stored as a job with status `refused`. Then the per-call cost limit, then budget admission. Input images are read from `ctx.attachments`, the provider runs, outputs are stored through `ctx.attachments` (`saveImages` for images, `saveFile` for audio and C2PA manifests), the cost is recorded, and the job record is written. A cancelled call stores no job.

**Cost.** `costMicros` is units times the model's price, computed from what the provider returned. When `ctx.budget` is mounted and the calling Session belongs to a resident, admission follows `budget.admissionRefusal()` and the cost is written with `budget.recordUsage()`. The ledger keys a row by account, Session and turn and a later write for the same key replaces it, so each media job uses a turn number from `2^40` upward that no model turn reaches, and stores it as `ledgerTurn`. A failed ledger write is logged, the result is still returned, and the job has no `ledgerTurn`. The token meter prices the returned image blocks from the Session log like any other image, so image tokens appear in the next request's pressure.

**Action class.** `media-generate` is a Stage 2 class that `ActionClass` does not contain yet. When `ctx.autonomy` is mounted, the three tools declare the closest existing class, `spend`, which the autonomy matrix already gates. A later change replaces the constant `MEDIA_ACTION_CLASS`.

**Storage.** Domain `media_job` (version 1), table `jobs`: one record per job with operation, status (`succeeded`, `refused`, `failed`), provider, model, finish time, Session id, units, cost, ledger turn, stored image references and file references. The tools find an image to edit by looking up the attachment id in this table, restricted to the calling Session.

<a id="further-exploration"></a>
## Further Exploration

- [Media subsystem](../../../docs/subsystems/media.md): service, providers, tools and the gallery card.
- [Budget package](../budget/README.md): the ledger the cost is written to.
- [Autonomy package](../autonomy/README.md): action classes.
- [Attachment package](../../attachment/attachment/README.md): where outputs are stored.

<a id="model-experience"></a>
## Model Experience

### Media tools

#### What the model sees

Three tools, each described as costing money.

- `image_generate { prompt, size?, count?, style?, references? }` returns one text block and one image block per image. The text names the provider, model, cost and the attachment ids.
- `image_edit { image, prompt, mask?, references? }` takes the attachment id of an image that a media tool made earlier in the same Session and returns the edited image the same way.
- `speech_synthesize { text, voice?, format? }` returns one text block and one audio file block.

A refusal, a cost limit or a budget limit reaches the model as a tool error whose message says what to change and never names the refused person or a credential.

#### Token effect

Each result costs the text block plus the route-priced tokens of every image block. A result with four images costs four images' worth of input on every later request in the Session, until compaction removes it. The three tool schemas add a few hundred tokens to the request.

#### KV Cache effect

The three tools are registered once with fixed text, so the prompt prefix is stable. Results are appended and never rewritten.

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- **No hosted provider yet.** This package defines the provider interface and a test provider. The hosted adapters ship in `media-cloud` and `media-comfyui`.
- **The Stage 2 action class is not in the autonomy matrix.** The tools use `spend` until the governance work adds `media-generate`.
- **Media spend is recorded under synthetic ledger turns.** The budget ledger has no non-model entry reason, so the ledger shows media jobs as `model-usage` rows with zero tokens. A dedicated reason needs a budget change.
- **Tools edit only images that media tools made in the same Session.** An uploaded image or one from a parent Session has no media job record to look up. The service API accepts any `ImageAttachmentRef`.
- **Policy matching is by name text.** `refuseNamedPersons` matches the prompt, not the picture, and does not catch nicknames or spellings that it does not list.
- **Output moderation is the provider's.** The service does not inspect generated pixels.
- **C2PA manifests are stored, not verified.** The service keeps the bytes the provider supplied and does not validate the signature.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
