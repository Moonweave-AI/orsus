# Media generation

English | [中文](media.zh.md)

The media subsystem (`ctx.media`, provided by [`@moonweaveai/dsh-experimental-media`](../../packages/experimental/media/README.md)) generates and edits images and synthesizes speech through one configured provider, stores every output as an attachment, and charges the cost to the calling resident.

## Operations and provider contract

`ctx.media` has four operations: `generateImage`, `editImage`, `upscale` and `synthesizeSpeech`. Each takes a request and a `MediaCall` (`signal`, optional `session`) and returns a result with `jobId`, `provider`, `model`, `units` and `costMicros`, where `costMicros` is in millionths of a US dollar.

A `MediaProvider` is `{ id, models, ...methods }`. Each `MediaModel` declares its `operations`, `sizes`, `formats`, `voices`, `factors`, `maxReferences`, `prices` and `moderation` (`refuses`, `filters` or `none`). Image prices are per output image and speech prices are per 1000 characters. `registerProvider()` fails with `MEDIA_INVALID_PROVIDER` when a model lists an operation without a method or a price, and returns a disposer.

## Resolution

`resolve(request)` is the explicit defaulting step. It selects the provider named by `config.provider`, then the model for the operation (`config.models` or the provider's first model that serves it), fills `size`, `count`, `format` and `voice` from the model, validates them against the model and the config limits, and prices the request. No provider registered under the configured id fails with `MEDIA_PROVIDER_NOT_CONFIGURED`; a missing `config.provider` fails at plugin load.

## Call order

1. **Policy.** A prompt or speech text that names a person in `refuseNamedPersons` is refused with `MEDIA_PROVIDER_REFUSED` (reason `policy`) before any provider call; the refusal is stored as a job with status `refused`.
2. **Cost cap.** An estimate above `maxJobCostUsd` fails with `MEDIA_BUDGET_REFUSED`.
3. **Budget admission.** When `ctx.budget` is mounted and the Session belongs to a resident, `admissionRefusal(residentId)` gates the call.
4. **Provider.** Input images are read through `ctx.attachments`. The provider runs under the caller's `AbortSignal`; a provider refusal becomes `MEDIA_PROVIDER_REFUSED` (reason `provider`) and any other failure becomes `MEDIA_PROVIDER_FAILED`.
5. **Store.** Images are saved with `saveImages`; audio and a supplied C2PA manifest are saved with `saveFile`. The manifest bytes are kept as the provider supplied them and are not verified.
6. **Charge and record.** The cost is written with `budget.recordUsage()` and the job record is persisted.

## Records and storage domain

Job state lives in the `media_job` storage domain (version 1), table `jobs`, keyed by the branded `MediaJobId`. A record holds operation, status (`succeeded`, `refused`, `failed`), provider, model, finish time, Session id, units, cost, ledger turn, and the stored image and file references. The domain is storage-owned and is not a Session event type, so it needs no Session persistence acknowledgement.

The budget ledger keys a row by account, Session and turn and replaces a later write for the same key, so each media job writes under a synthetic ledger turn starting at `2^40`. The ledger therefore shows media jobs as `model-usage` rows with zero tokens until the budget package has a non-model entry reason.

## Tools

`image_generate`, `image_edit` and `speech_synthesize` call the service and are attested as write effects. When `ctx.autonomy` is mounted they declare the action class `spend`, the closest existing class to the Stage 2 `media-generate`.

- `image_generate { prompt, size?, count?, style?, references? }` returns a text block naming provider, model, cost and attachment ids, and one image block per image.
- `image_edit { image, prompt, mask?, references? }` takes the attachment id of an image a media tool made earlier in the same Session, looked up in the `jobs` table.
- `speech_synthesize { text, voice?, format? }` returns a text block and one audio file block.

Successful results carry `presentationMeta.images` so the Web client can show a gallery without reading the model-facing blocks.

## Gallery card

The Web client shows two or more generated images as a grid. `@moonweaveai/dsh-client-ui-attachment` renders the grid in the `tool.call.images` slot of the tool card, and `@moonweaveai/dsh-client-ui-deliverables` renders the images of a turn in the turn-tail slot next to the other deliverables. Both resolve image URLs through `ctx.uiConversation.imageUrl` and fall back to the single-image card when the gallery slot has no factory.

## Error codes

All failures raise `MediaError` with `MEDIA_PROVIDER_REFUSED` (reason `policy` or `provider`), `MEDIA_PROVIDER_NOT_CONFIGURED`, `MEDIA_INVALID_PROVIDER`, `MEDIA_UNSUPPORTED`, `MEDIA_INVALID_REQUEST`, `MEDIA_BUDGET_REFUSED`, `MEDIA_PROVIDER_FAILED`, `MEDIA_STORAGE_FAILED` or `MEDIA_NOT_FOUND`. Messages carry no credential value, Host path or refused name.
