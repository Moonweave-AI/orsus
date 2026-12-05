# Media generation

English | [中文](media.zh.md)

The media subsystem (`ctx.media`, provided by [`@moonweaveai/dsh-experimental-media`](../../packages/experimental/media/README.md)) generates and edits images and synthesizes speech through one configured provider, stores every output as an attachment, and charges the cost to the calling resident.

<a id="operations-and-provider-contract"></a>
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

<a id="records-and-storage-domain"></a>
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

<a id="comfyui-provider"></a>
## ComfyUI provider

[`@moonweaveai/dsh-experimental-media-comfyui`](../../packages/experimental/media-comfyui/README.md) registers the `comfyui` provider, which runs ComfyUI workflow templates on a server inside a GPU environment. One model exists per `model` id in the template files; `generateImage` uses its text-to-image template, and `editImage` uses its image-to-image template, or its inpainting template when the request carries a mask. The provider uploads input images, submits the workflow, polls the job history, downloads the output images and maps every server failure to `MEDIA_PROVIDER_FAILED`. Relay processes connect to a loopback address inside the environment. The provider checks the output count before downloading images. A cancelled call attempts to interrupt a running job or remove a pending job, and logs when it cannot confirm cancellation. Prices come from the `imageMicros` setting, which defaults to zero.

## Hosted adapters

[`@moonweaveai/dsh-experimental-media-cloud`](../../packages/experimental/media-cloud/README.md) registers the providers `openai`, `google` and `bfl` (direct or through fal), each a plugin at its own subpath. An adapter reads its API key from `ctx.credentials` at the start of every call and sends it only to its own API host. It runs under configured timeout, retry and response-size limits and retries only requests that cannot bill twice. It maps provider answers to `MediaError`: a content-policy block to `MEDIA_PROVIDER_REFUSED` (reason `provider`), a missing or rejected key to `MEDIA_PROVIDER_NOT_CONFIGURED`, a rejected request to `MEDIA_INVALID_REQUEST`, and every other failure to `MEDIA_PROVIDER_FAILED`.

## Error codes

All failures raise `MediaError` with `MEDIA_PROVIDER_REFUSED` (reason `policy` or `provider`), `MEDIA_PROVIDER_NOT_CONFIGURED`, `MEDIA_INVALID_PROVIDER`, `MEDIA_UNSUPPORTED`, `MEDIA_INVALID_REQUEST`, `MEDIA_BUDGET_REFUSED`, `MEDIA_PROVIDER_FAILED`, `MEDIA_STORAGE_FAILED` or `MEDIA_NOT_FOUND`. Messages carry no credential value, Host path or refused name.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxmedia--mediaservice"></a>

### `ctx.media` — `MediaService`

The media service. Providers register into it; the configured one serves every call.

```ts cordis-catalog
/**
 * Register a provider.
 * @param provider - provider with its declared models.
 * @returns a disposer. Calling it again has no effect.
 * @throws MediaError `MEDIA_INVALID_PROVIDER` when the declaration is unusable or the id is taken.
 */
registerProvider(provider: MediaProvider): () => void

/**
 * Bind a request to the configured provider and model, fill defaults, validate, and price it.
 * @param input - request tagged by operation.
 * @returns the resolved request; nothing has run and nothing is recorded.
 * @throws MediaError when the configured provider is not registered, the operation is not served, or the request is invalid.
 */
resolve(input: MediaRequest): ResolvedMedia

/**
 * Generate images.
 * @param request - prompt and options.
 * @param call - cancellation and the calling Session.
 * @returns stored images with cost.
 * @throws MediaError for refusals, budget limits, provider failures, and storage failures.
 */
generateImage(request: GenerateImageRequest, call: MediaCall): Promise<ImageJobResult>

/**
 * Edit an image.
 * @param request - source image, optional mask, and prompt.
 * @param call - cancellation and the calling Session.
 * @returns stored images with cost.
 * @throws MediaError for refusals, budget limits, provider failures, and storage failures.
 */
editImage(request: EditImageRequest, call: MediaCall): Promise<ImageJobResult>

/**
 * Upscale an image.
 * @param request - source image and factor.
 * @param call - cancellation and the calling Session.
 * @returns the stored image with cost.
 * @throws MediaError for budget limits, provider failures, and storage failures.
 */
upscale(request: UpscaleRequest, call: MediaCall): Promise<ImageJobResult>

/**
 * Synthesize speech.
 * @param request - text, voice, and format.
 * @param call - cancellation and the calling Session.
 * @returns the stored audio file with cost.
 * @throws MediaError for refusals, budget limits, provider failures, and storage failures.
 */
async synthesizeSpeech(request: SynthesizeSpeechRequest, call: MediaCall): Promise<SpeechJobResult>

/**
 * Read one stored job record.
 * @param id - job id.
 * @returns the record, or `undefined` when none has that id.
 */
job(id: MediaJobId): MediaJobRecord | undefined

/**
 * Find a stored image that an earlier job produced, by its attachment id.
 * @param attachmentId - id the model read from an earlier tool result.
 * @param sessionId - when given, only jobs of that Session qualify.
 * @returns the image reference, or `undefined` when no qualifying job produced it.
 */
imageByAttachmentId(attachmentId: string, sessionId?: string): ImageAttachmentRef | undefined

/**
 * Sum the cost of the succeeded jobs of one Session.
 * @param sessionId - Session to total.
 * @returns micros of one US dollar.
 */
spendMicros(sessionId: string): number

/** Stop accepting calls. Registered providers stay registered until their disposers run. */
close(): void
```

Types: [EditImageRequest](media.md#operations-and-provider-contract) · [GenerateImageRequest](media.md#operations-and-provider-contract) · [ImageAttachmentRef](attachment.md) · [ImageJobResult](media.md#operations-and-provider-contract) · [MediaCall](media.md#operations-and-provider-contract) · [MediaJobId](media.md#records-and-storage-domain) · [MediaJobRecord](media.md#records-and-storage-domain) · [MediaProvider](media.md#operations-and-provider-contract) · [MediaRequest](media.md#operations-and-provider-contract) · [ResolvedMedia](media.md#operations-and-provider-contract) · [SpeechJobResult](media.md#operations-and-provider-contract) · [SynthesizeSpeechRequest](media.md#operations-and-provider-contract) · [UpscaleRequest](media.md#operations-and-provider-contract)

Source: [`packages/experimental/media/src/service.ts`](../../packages/experimental/media/src/service.ts)
<!-- END GENERATED cordis-surface -->
