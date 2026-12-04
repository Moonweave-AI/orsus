---
description: "Hosted media providers for ctx.media: OpenAI, Google and Black Forest Labs (direct or through fal) as Cordis plugins with credential-store keys and typed failures."
kind: "package-reference"
---

# @moonweaveai/dsh-experimental-media-cloud

English | [中文](README.zh.md)

## Summary

Registers hosted providers with `ctx.media`: `openai` (`gpt-image-1` images and `gpt-4o-mini-tts` speech), `google` (Imagen and Gemini images, Gemini speech) and `bfl` (FLUX images, through `api.bfl.ai` or fal). Each is a plugin at its own subpath. Each call reads its API key from `ctx.credentials`, runs under configured timeout, retry and size limits, and fails with the typed errors of `@moonweaveai/dsh-experimental-media`. The package root exports only the shared transport helpers.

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

Choose this package when the deployment pays a hosted provider for images or speech. Mount `@moonweaveai/dsh-experimental-media` with `provider` set to the id of one adapter, mount a credential store such as `@moonweaveai/dsh-credentials-local`, and store the provider key under the reference the adapter reads. The adapters run on the Host; an environment never receives the key.

### Minimal configuration

```yaml
- name: '@moonweaveai/dsh-experimental-media-cloud/openai'
- name: '@moonweaveai/dsh-experimental-media'
  config:
    provider: openai
```

| Subpath module | Provider id | Models | Credential reference |
|---|---|---|---|
| `./openai` | `openai` | `gpt-image-1` (generate, edit), `gpt-4o-mini-tts` (speech) | `OPENAI_API_KEY` |
| `./google` | `google` | `imagen-4.0-generate-001` (generate), `gemini-2.5-flash-image` (generate, edit), `gemini-2.5-flash-preview-tts` (speech) | `GEMINI_API_KEY` |
| `./bfl` | `bfl` | `flux-pro-1.1` (generate), `flux-kontext-pro` (edit), `flux-pro-1.0-fill` (edit inside a mask) | `BFL_API_KEY`, or `FAL_KEY` with `route: fal` |

Every adapter takes these settings. Unknown keys, an unknown model and out-of-range numbers fail at load.

| Field | Default | Meaning |
|---|---|---|
| `id` | per adapter | Provider id that the `media` config selects. Change it to mount two adapters of one kind. |
| `apiKeyRef` | per adapter | Credential reference name, a POSIX identifier such as `OPENAI_API_KEY`. The key itself is never configuration. |
| `baseUrl` | per adapter | Endpoint up to the version. `https`, or `http` on a loopback host, with no credentials, query or fragment. |
| `models` | all of the catalog | Model ids offered. The first enabled model that serves an operation is its default. |
| `priceMicros` | `{}` | Price override in millionths of a US dollar per model id: per image, or per 1000 speech characters. |
| `timeoutMs` | 120000 | Longest wait for one HTTP request, 1000 to 600000. |
| `maxRetries` | 2 | Retries of a rate-limit or unavailable answer, 0 to 5. |
| `retryDelayMs` | 1000 | Delay before the first retry; each later retry doubles it. Up to 60000. |
| `maxResponseBytes` | 33554432 | Largest response body, in bytes. |

`openai` also takes `imageQuality` (`low`, `medium` or `high`, default `medium`). `bfl` also takes `route` (`direct` or `fal`, default `direct`), `safetyTolerance` (0 to 6, default 2), `pollIntervalMs` (default 1000) and `pollTimeoutMs` (default 120000). With `route: fal`, `baseUrl` defaults to `https://queue.fal.run` and `apiKeyRef` to `FAL_KEY`.

The plugins need `media` and `credentials`.

### Credentials

Each call resolves `apiKeyRef` through `ctx.credentials.resolve()`, so a rotated key applies to the next call without a restart. A missing key fails the call with `MEDIA_PROVIDER_NOT_CONFIGURED` before any request. The key goes only into the request header of the provider's own API host. Error messages, logs and recorded fixtures never contain it, and error text that a provider returns is scrubbed of the key and cut to 200 characters.

### Failures

| Situation | Error |
|---|---|
| Provider content policy blocks the request | `MEDIA_PROVIDER_REFUSED`, reason `provider` |
| Missing key, or HTTP 401 or 403 | `MEDIA_PROVIDER_NOT_CONFIGURED`; the message names the credential reference |
| HTTP 400, 413 or 422 | `MEDIA_INVALID_REQUEST` with the scrubbed provider message |
| A mask the model cannot use, or a fill model without a mask | `MEDIA_UNSUPPORTED` or `MEDIA_INVALID_REQUEST`, before any request |
| Rate limit after the retries, other HTTP errors, timeout, network failure, oversized or unreadable response, a job that does not finish | `MEDIA_PROVIDER_FAILED` |

Cancelling the call aborts the request in flight, a retry delay or a poll delay, and rejects with the abort reason.

### Recorded tests

The tests replay documented provider responses through an injected `fetch`. They make no network call and hold no key. The real-API suites `tests/*.e2e.ts` skip unless `CANTILUNE_MEDIA_CLOUD_E2E=1` is set and the provider's key is in the environment; they spend money.

<a id="understand-the-implementation"></a>
## Understand the implementation

**Transport.** `CloudHttp` sends one request under an own timer and the caller's signal, reads the body with a size limit, and retries only what cannot bill twice: HTTP 429 and 503 for every request, and any server error or network failure for repeatable requests (status polls and downloads). A timeout is never retried, because the provider may still be working. `CloudClient` adds the credential read and the mapping of non-2xx answers through `httpFailure`.

**Wire parsing.** Each adapter parses provider JSON with a schema and treats the bytes of every image as untrusted: the media type comes from the file signature, not from a header or field.

**Sizes.** The media service validates `WIDTHxHEIGHT` sizes. OpenAI and BFL take them as pixel sizes. Google maps each declared size to an aspect ratio and the API picks the pixels.

**Batches.** OpenAI returns up to 10 images per request and Imagen up to 4; larger counts become several requests. Gemini and BFL make one request per image.

**BFL jobs.** A job is submitted, polled every `pollIntervalMs` for at most `pollTimeoutMs`, and its signed result URL is downloaded without the key. The status and result URLs must share the origin of `baseUrl`, so the key cannot be sent to another host. Through fal the job is submitted to the queue, polled at its status URL and read at its response URL.

**Prices.** Prices in the catalogs are estimates of the providers' list prices. Billing is per unit as the media service defines it; set `priceMicros` when the real price differs, for example for another `imageQuality`.

<a id="further-exploration"></a>
## Further Exploration

- [Media package](../media/README.md): the service, the provider interface and the typed errors.
- [Media subsystem](../../../docs/subsystems/media.md): provider contract and hosted adapters.
- [Credentials package](../../credentials/credentials/README.md): `ctx.credentials` and credential references.

<a id="model-experience"></a>
## Model Experience

### Hosted media providers

#### What the model sees

The providers register no prompt text or tool schemas. The `image_generate`, `image_edit` and `speech_synthesize` tools of the media package keep their names and schemas. A failure reaches the model as that tool's error; its message names the provider and what to change and never a credential value.

#### Token effect

Zero direct token effect. Image tokens come from the image blocks that the media tools return.

#### KV Cache effect

This package appends or modifies no model-visible messages, so an existing prompt prefix stays reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No upscaling.** None of the three adapters declares `upscale`. A provider for it ships separately.
- **Fixtures are documented wire formats.** The recorded exchanges follow each provider's public API reference; they were not captured from live calls, which need paid keys. The real-API suites check the live formats once the Lead enables them.
- **Prices are estimates.** Providers bill by quality, resolution and tokens; the media service bills a flat price per image or per 1000 characters.
- **Retries are conservative.** A server error on a submit is not retried, so a transient 500 fails the call. `Retry-After` headers are not read.
- **Google edits take no mask.** `gemini-2.5-flash-image` follows instructions only; a mask fails with `MEDIA_UNSUPPORTED`. The model declares PNG output and the adapter keeps whatever image bytes Gemini returns.
- **BFL edits choose a model.** `flux-kontext-pro` edits by instruction and `flux-pro-1.0-fill` edits inside a mask; the default edit model is Kontext, and `models.editImage` of the media config selects the other.
- **No gateway mode.** The adapters run on the Host and read `ctx.credentials`. Pointing `baseUrl` at an environment credential gateway is not supported.
- **Provider moderation is the provider's.** The adapters pass refusals through and do not screen prompts.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
