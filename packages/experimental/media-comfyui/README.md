---
description: "Media provider that runs ComfyUI workflow templates on a server inside a GPU environment, reached only through the environment."
kind: "package-reference"
---

# @moonweaveai/cantilune-experimental-media-comfyui

English | [中文](README.zh.md)

## Summary

Registers the `comfyui` provider with `ctx.media`. It turns text-to-image, image-to-image and inpainting requests into ComfyUI API-format workflows, submits them to a ComfyUI server that runs inside a configured environment, follows the job until it finishes, downloads the images and maps failures to media errors. Relay processes connect to the server over loopback inside the leased environment.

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

Choose this package when image generation should run on a GPU that the deployment owns, in a container (`environment-docker`) or on a machine reached through `environment-ssh`, and cost is the compute rather than a per-image fee. Mount it with `@moonweaveai/cantilune-experimental-media`; the environment must already run a ComfyUI server, the package does not install or start one.

### Minimal configuration

```yaml
- name: '@moonweaveai/cantilune-experimental-media'
  config:
    provider: comfyui
- name: '@moonweaveai/cantilune-experimental-media-comfyui'
  config:
    environment: env_0f6c2a1e
    port: 8188
```

| Field | Default | Meaning |
|---|---|---|
| `environment` | required | Id of the environment that runs the server. A missing or blank value fails the load. |
| `providerId` | `comfyui` | Provider id that the `media` config selects. |
| `host`, `port` | `127.0.0.1`, `8188` | Loopback address and port inside the environment. Bind ComfyUI to `127.0.0.1` or `::1` and use the same address for `host`. |
| `relayCommand` | `node` | Executable inside the environment that runs the relay program. The image needs it. |
| `relayGraceMs`, `maxConnections` | 2000, 4 | Milliseconds a relay process may take to exit, and most relay processes one job keeps open. |
| `templateDirectory` | bundled | Absolute directory of template files. Absent selects the three templates this package ships. |
| `pollIntervalMs` | 1000 | Milliseconds between checks of a submitted workflow, at least 50 and below `jobTimeoutMs`. |
| `requestTimeoutMs` | 60000 | Milliseconds one HTTP request may take. |
| `jobTimeoutMs` | 600000 | Milliseconds from workflow submission through the last output download. Server cancellation and resource cleanup follow separately. |
| `maxOutputBytes` | 64 MiB | Largest HTTP response body accepted, which bounds one downloaded image. |
| `maxUploadBytes` | 32 MiB | Largest input image uploaded to the server. |
| `imageMicros` | 0 | Price of one generated image in millionths of a US dollar. The default records no spend. |

The plugin needs `media`, `environments` and `remoteHelper`. Unknown keys, a blank `environment`, `providerId` or `relayCommand`, a `host` other than the two loopback literals, a relative `templateDirectory`, and any invalid or unreadable template fail at load, before the provider registers.

### Templates

A template is a JSON file, not code. It holds an API-format ComfyUI workflow in which a value of the form `{"$param": "prompt"}` marks where a request value goes.

```json
{
  "version": 1,
  "model": "sd15",
  "kind": "text-to-image",
  "sizes": ["512x512", "768x768"],
  "output": "9",
  "workflow": { "5": { "class_type": "EmptyLatentImage", "inputs": { "width": { "$param": "width" }, "height": { "$param": "height" }, "batch_size": { "$param": "count" } } } }
}
```

| Kind | Required parameters | Optional |
|---|---|---|
| `text-to-image` | `prompt`, `width`, `height`, `count` | `seed` |
| `image-to-image` | `prompt`, `image` | `seed` |
| `inpainting` | `prompt`, `image`, `mask` | `seed` |

`model` groups templates: all templates with one `model` form one media model, with at most one per kind. `sizes` lists the accepted `WIDTHxHEIGHT` values of a `text-to-image` template and is rejected on other kinds. `output` is the id of the node whose images are the result. `image` and `mask` receive the file name of an image that the provider uploaded. The mask uses the alpha channel: the transparent area is the region to change.

Load rejects unknown fields, a kind without its required parameters, a parameter the kind does not take, an object that is not a parameter, a parameter inside a list, a link to a node that does not exist, a missing `output` node, a file over 1 MiB, a second template of the same kind for one model, and an empty directory. The shipped `sd15` templates name the checkpoints `v1-5-pruned-emaonly.safetensors` and `sd-v1-5-inpainting.ckpt`; copy them into your own `templateDirectory` and edit them to match the models your server holds.

### Operations

| Media operation | Served by |
|---|---|
| `generateImage` | the model's `text-to-image` template, with `count` as the batch size |
| `editImage` without `mask` | the model's `image-to-image` template |
| `editImage` with `mask` | the model's `inpainting` template |

A model without the template an edit needs fails with `MEDIA_UNSUPPORTED` and names what is missing. `upscale` and `synthesizeSpeech` are not served, and the models accept no reference images. The provider expects PNG output. If generation lists more images than requested or editing lists more than one image, the provider fails before downloading anything.

### Failures

The provider reports server and job failures as `MEDIA_PROVIDER_FAILED`. It uses fixed diagnostics and HTTP status codes for model-visible messages. For workflow validation and execution details, check the ComfyUI server logs. An input larger than `maxUploadBytes` is `MEDIA_INVALID_REQUEST`. A Host environment without a mounted subprocess runtime is `MEDIA_PROVIDER_NOT_CONFIGURED`. ComfyUI has no moderation, so the provider never refuses a request itself.

### Cancellation

On abort, timeout, or plugin unload, the provider checks the queue, requests deletion of a matching pending workflow, and checks the queue again. A workflow that has started may continue because some ComfyUI versions apply interrupts server-wide. With a lost submission response, the provider can match only the prompt ID it submitted. Some ComfyUI versions assign their own ID. If the provider cannot confirm cancellation, it keeps the original failure and logs a warning to check the server queue before retrying.

<a id="understand-the-implementation"></a>
## Understand the implementation

**Reaching the server.** Each job leases the configured environment with a `system` holder, mounts a subprocess runtime over the lease's remote-helper connection (or uses the mounted runtime of the Host environment), and sends every HTTP request over its own relay process, which copies its standard streams to the server's TCP port from inside the environment. The relay connects only to numeric loopback in the leased environment. The provider bundles the relay implementation from `@moonweaveai/cantilune-mcp-client`. Closing a job ends every relay process, stops the runtime, drops the connection name and releases the lease, in that order. The relay process runs in the helper's workspace directory, or in the Host process directory for the Host environment.

**Job.** The provider uploads each input image with `POST /upload/image` under a generated name, fills the template, submits it with `POST /prompt`, checks `GET /history/<id>` every `pollIntervalMs`, and downloads each image of the output node with `GET /view`. A history entry marks the job finished. The provider checks its status and output count before downloading images. A job is bound to the call's signal and to the provider's own shutdown signal. Uploaded input files stay in the server's input directory, because ComfyUI has no delete call for them.

**Models and price.** One model exists per `model` id found in the templates. Its operations follow its templates, its sizes come from its `text-to-image` template, and its price is `imageMicros` for every operation. The seed of each job is random.

**Teardown.** Unloading the plugin unregisters the provider and aborts active jobs. Each job keeps its subprocess runtime and lease until its cancellation requests and relay shutdown finish.

<a id="further-exploration"></a>
## Further Exploration

- [Media subsystem](../../../docs/subsystems/media.md): service, providers and tools.
- [Media package](../media/README.md): the provider interface and the typed errors.
- [Environment package](../environment/README.md): leases and connections.
- [SSH environment provider](../environment-ssh/README.md): GPU machines reached over SSH.

<a id="model-experience"></a>
## Model Experience

### ComfyUI provider

#### What the model sees

The provider registers no prompt text or tool schemas. The media tools keep their names and schemas. Their results name provider `comfyui`, the model id of the templates (`sd15` for the shipped ones) and the cost, and the error for an unsupported size lists the sizes of the `text-to-image` template.

#### Token effect

No direct token effect beyond the image blocks of the media tools, which cost what every image costs.

#### KV Cache effect

Nothing is added to the prompt prefix. Results are appended like any tool result.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Progress is polled.** The provider checks the history endpoint and does not open the ComfyUI WebSocket, so it reports no step progress.
- **The server is not managed.** The environment image must start ComfyUI, hold the checkpoints the templates name, and contain the `relayCommand` executable.
- **One environment per provider.** `environment` names a single environment; a deployment with several GPU machines mounts one plugin instance per provider id.
- **Each job leases the environment anew.** A job opens its own lease, runtime and relay processes, so a burst of short jobs pays the setup each time.
- **Uploads accumulate.** Input images of edit jobs remain in the server's input directory.
- **Only PNG output and no references.** Templates must end in a PNG-writing node, and the models declare no reference images, upscaling or speech.
- **Templates are validated, not executed.** The package checks the graph structure and parameters; whether a node class or model file exists is known only when the server runs the workflow.
- **The GPU test is owner-local.** `tests/gpu.expected.e2e.ts` needs an NVIDIA Docker Engine, an image with ComfyUI, and `CANTILUNE_EXPECTED_COMFYUI_GPU=1`. It waits for the read-only system stats endpoint before submitting a workflow. The exchanges in `tests/fixtures` are authored API fixtures. Live recordings for all three workflows are still pending.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
