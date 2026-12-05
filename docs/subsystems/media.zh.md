# 媒体生成

[English](media.md) | 中文

媒体子系统（`ctx.media`，由 [`@moonweaveai/dsh-experimental-media`](../../packages/experimental/media/README.zh.md) 提供）通过一个已配置的提供方生成和编辑图像、合成语音，把每个输出保存为附件，并把费用记到调用方 resident 名下。

<a id="operations-and-provider-contract"></a>
## 操作与提供方约定

`ctx.media` 有四个操作：`generateImage`、`editImage`、`upscale` 和 `synthesizeSpeech`。每个操作接收一个请求和一个 `MediaCall`（`signal`，可选 `session`），返回带有 `jobId`、`provider`、`model`、`units` 和 `costMicros` 的结果，其中 `costMicros` 以百万分之一美元计。

`MediaProvider` 是 `{ id, models, ...methods }`。每个 `MediaModel` 声明其 `operations`、`sizes`、`formats`、`voices`、`factors`、`maxReferences`、`prices` 和 `moderation`（`refuses`、`filters` 或 `none`）。图像价格按每张输出图计，语音价格按每 1000 个字符计。模型列出某个操作却没有对应方法或价格时，`registerProvider()` 以 `MEDIA_INVALID_PROVIDER` 失败，成功时返回释放函数。

## 解析

`resolve(request)` 是显式的默认值填充步骤。它先选出 `config.provider` 指定的提供方，再选出该操作的模型（`config.models`，否则取该提供方第一个支持此操作的模型），用模型填充 `size`、`count`、`format` 和 `voice`，按模型和配置上限校验，并为请求定价。配置的 id 下没有已注册的提供方时以 `MEDIA_PROVIDER_NOT_CONFIGURED` 失败；缺少 `config.provider` 时在插件加载时失败。

## 调用顺序

1. **策略。** 提示词或语音文本中含有 `refuseNamedPersons` 里的人名时，在任何提供方调用之前以 `MEDIA_PROVIDER_REFUSED`（原因 `policy`）拒绝；该拒绝作为状态为 `refused` 的作业保存。
2. **费用上限。** 估算超过 `maxJobCostUsd` 时以 `MEDIA_BUDGET_REFUSED` 失败。
3. **预算准入。** 已挂载 `ctx.budget` 且 Session 属于某个 resident 时，由 `admissionRefusal(residentId)` 决定是否放行。
4. **提供方。** 输入图像通过 `ctx.attachments` 读取。提供方在调用方的 `AbortSignal` 下运行；提供方拒绝变为 `MEDIA_PROVIDER_REFUSED`（原因 `provider`），其他失败变为 `MEDIA_PROVIDER_FAILED`。
5. **保存。** 图像用 `saveImages` 保存；音频和提供方给出的 C2PA 清单用 `saveFile` 保存。清单字节按提供方给出的原样保留，不做校验。
6. **计费与记录。** 费用通过 `budget.recordUsage()` 写入，作业记录随后持久化。

<a id="records-and-storage-domain"></a>
## 记录与存储域

作业状态存放在 `media_job` 存储域（版本 1）的 `jobs` 表中，键为带品牌的 `MediaJobId`。记录包含操作、状态（`succeeded`、`refused`、`failed`）、提供方、模型、完成时间、Session id、用量、费用、账本回合，以及已保存的图像和文件引用。该存储域归存储层所有，不是 Session 事件类型，因此不需要 Session 持久化确认记录。

预算账本以账户、Session 和回合为键记录一行，同一键的后一次写入会替换前一次，因此每个媒体作业写入从 `2^40` 起的合成账本回合。在预算包提供非模型条目原因之前，账本把媒体作业显示为令牌数为零的 `model-usage` 行。

## 工具

`image_generate`、`image_edit` 和 `speech_synthesize` 调用该服务，并被声明为写入效果。挂载 `ctx.autonomy` 时，它们声明动作类别 `spend`，这是最接近第二阶段 `media-generate` 的现有类别。

- `image_generate { prompt, size?, count?, style?, references? }` 返回一个说明提供方、模型、费用和附件 id 的文本块，以及每张图像一个图像块。
- `image_edit { image, prompt, mask?, references? }` 接收同一 Session 中此前由媒体工具生成的图像的附件 id，并在 `jobs` 表中查找。
- `speech_synthesize { text, voice?, format? }` 返回一个文本块和一个音频文件块。

成功结果带有 `presentationMeta.images`，使 Web 客户端无需读取面向模型的块即可显示图库。

## 图库卡片

Web 客户端把两张及以上的生成图像显示为网格。`@moonweaveai/dsh-client-ui-attachment` 在工具卡片的 `tool.call.images` 槽位渲染网格，`@moonweaveai/dsh-client-ui-deliverables` 在回合尾部槽位与其他交付物并列渲染本回合的图像。两者都通过 `ctx.uiConversation.imageUrl` 解析图像地址，图库槽位没有工厂时回退到单图卡片。

<a id="comfyui-provider"></a>
## ComfyUI 提供方

[`@moonweaveai/dsh-experimental-media-comfyui`](../../packages/experimental/media-comfyui/README.zh.md) 注册 `comfyui` 提供方，它在 GPU 环境内的服务器上运行 ComfyUI 工作流模板。模板文件中的每个 `model` id 对应一个模型；`generateImage` 使用其文生图模板，`editImage` 使用其图生图模板，请求带蒙版时使用其局部重绘模板。提供方上传输入图像、提交工作流、轮询任务历史、下载输出图像，并把服务器的每种失败映射为 `MEDIA_PROVIDER_FAILED`。中继进程连接环境内的回环地址。提供方在下载图像前检查输出数量。调用取消时，提供方会尝试中断正在运行的任务或删除待运行的任务，并在无法确认取消时记录警告。价格取自 `imageMicros` 设置，默认值为零。

## 托管适配器

[`@moonweaveai/dsh-experimental-media-cloud`](../../packages/experimental/media-cloud/README.zh.md) 注册提供方 `openai`、`google` 和 `bfl`（直连或经由 fal），每个都是各自子路径下的插件。适配器在每次调用开始时从 `ctx.credentials` 读取其 API 密钥，且只把它发往自己的 API 主机。它在配置的超时、重试和响应大小限制下运行，只重试不会重复计费的请求。它把提供方应答映射为 `MediaError`：内容策略拦截映射为 `MEDIA_PROVIDER_REFUSED`（原因 `provider`），缺少或被拒绝的密钥映射为 `MEDIA_PROVIDER_NOT_CONFIGURED`，被拒绝的请求映射为 `MEDIA_INVALID_REQUEST`，其余失败映射为 `MEDIA_PROVIDER_FAILED`。

## 错误码

所有失败都抛出 `MediaError`，错误码为 `MEDIA_PROVIDER_REFUSED`（原因 `policy` 或 `provider`）、`MEDIA_PROVIDER_NOT_CONFIGURED`、`MEDIA_INVALID_PROVIDER`、`MEDIA_UNSUPPORTED`、`MEDIA_INVALID_REQUEST`、`MEDIA_BUDGET_REFUSED`、`MEDIA_PROVIDER_FAILED`、`MEDIA_STORAGE_FAILED` 或 `MEDIA_NOT_FOUND`。消息不含凭据值、主机路径或被拒绝的姓名。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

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

Types: [EditImageRequest](media.zh.md#operations-and-provider-contract) · [GenerateImageRequest](media.zh.md#operations-and-provider-contract) · [ImageAttachmentRef](attachment.zh.md) · [ImageJobResult](media.zh.md#operations-and-provider-contract) · [MediaCall](media.zh.md#operations-and-provider-contract) · [MediaJobId](media.zh.md#records-and-storage-domain) · [MediaJobRecord](media.zh.md#records-and-storage-domain) · [MediaProvider](media.zh.md#operations-and-provider-contract) · [MediaRequest](media.zh.md#operations-and-provider-contract) · [ResolvedMedia](media.zh.md#operations-and-provider-contract) · [SpeechJobResult](media.zh.md#operations-and-provider-contract) · [SynthesizeSpeechRequest](media.zh.md#operations-and-provider-contract) · [UpscaleRequest](media.zh.md#operations-and-provider-contract)

Source: [`packages/experimental/media/src/service.ts`](../../packages/experimental/media/src/service.ts)
<!-- END GENERATED cordis-surface -->
