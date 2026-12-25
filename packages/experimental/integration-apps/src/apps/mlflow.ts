/**
 * MLflow app definition: search and create experiments and runs, log metrics and parameters, browse registered models
 * and model versions, and poll for new model versions via the MLflow REST API 2.0.
 * @module
 */

import type { AppPresentation, StateField } from '@moonweaveai/orsus-experimental-integrations'
import { basicAuth, clip, defineApp, noAuth, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import type {
  AppContext, AppDefinition, AppEvent, CheckResult, EventSource, LocalText, OperationDefinition, PageStyle,
} from '@moonweaveai/orsus-experimental-integrations/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { z } from 'zod'

const Millis = z.union([z.number(), z.string().regex(/^\d+$/u)]).transform(value => Number(value))

const KeyValue = z.object({
  key: z.string(),
  value: z.string(),
})

const Metric = z.object({
  key: z.string(),
  value: z.number(),
  timestamp: Millis.nullish(),
  step: z.union([z.number(), z.string()]).transform(value => Number(value)).nullish(),
})

const Experiment = z.object({
  experiment_id: z.string(),
  name: z.string(),
  artifact_location: z.string().nullish(),
  lifecycle_stage: z.string().nullish(),
  creation_time: Millis.nullish(),
  last_update_time: Millis.nullish(),
  tags: z.array(KeyValue).nullish(),
})

const SearchExperimentsResponse = z.object({
  experiments: z.array(Experiment).default([]),
  next_page_token: z.string().nullish(),
})

const GetExperimentResponse = z.object({
  experiment: Experiment,
})

const CreateExperimentResponse = z.object({
  experiment_id: z.string(),
})

const RunInfo = z.object({
  run_id: z.string(),
  run_name: z.string().nullish(),
  experiment_id: z.string(),
  user_id: z.string().nullish(),
  status: z.string().nullish(),
  start_time: Millis.nullish(),
  end_time: Millis.nullish(),
  artifact_uri: z.string().nullish(),
  lifecycle_stage: z.string().nullish(),
})

const RunData = z.object({
  metrics: z.array(Metric).nullish(),
  params: z.array(KeyValue).nullish(),
  tags: z.array(KeyValue).nullish(),
})

const Run = z.object({
  info: RunInfo,
  data: RunData.nullish(),
})

const SearchRunsResponse = z.object({
  runs: z.array(Run).default([]),
  next_page_token: z.string().nullish(),
})

const SingleRunResponse = z.object({
  run: Run,
})

const ModelVersion = z.object({
  name: z.string(),
  version: z.union([z.string(), z.number()]).transform(String),
  creation_timestamp: Millis.nullish(),
  last_updated_timestamp: Millis.nullish(),
  user_id: z.string().nullish(),
  current_stage: z.string().nullish(),
  description: z.string().nullish(),
  source: z.string().nullish(),
  run_id: z.string().nullish(),
  status: z.string().nullish(),
  tags: z.array(KeyValue).nullish(),
})

const RegisteredModel = z.object({
  name: z.string(),
  creation_timestamp: Millis.nullish(),
  last_updated_timestamp: Millis.nullish(),
  user_id: z.string().nullish(),
  description: z.string().nullish(),
  latest_versions: z.array(ModelVersion).nullish(),
  tags: z.array(KeyValue).nullish(),
})

const SearchRegisteredModelsResponse = z.object({
  registered_models: z.array(RegisteredModel).default([]),
  next_page_token: z.string().nullish(),
})

const SearchModelVersionsResponse = z.object({
  model_versions: z.array(ModelVersion).default([]),
  next_page_token: z.string().nullish(),
})

const EmptyObject = z.object({})

const PAGE_TOKEN_STYLE: PageStyle = {
  kind: 'cursor',
  parameter: 'page_token',
  read: (body) => {
    const parsed = z.object({ next_page_token: z.string().nullish() }).safeParse(body)
    const token = parsed.success ? parsed.data.next_page_token : undefined
    return token == null || token === '' ? undefined : token
  },
}

function millisToIso(value: number | null | undefined): string | null {
  if (value == null || !Number.isFinite(value)) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function kvRecord(items: readonly z.infer<typeof KeyValue>[] | null | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const item of items ?? []) out[item.key] = clip(item.value, 500)
  return out
}

function formatExperiment(item: z.infer<typeof Experiment>) {
  return {
    experimentId: item.experiment_id,
    name: item.name,
    lifecycleStage: item.lifecycle_stage ?? '',
    artifactLocation: item.artifact_location ?? '',
    createdAt: millisToIso(item.creation_time),
    updatedAt: millisToIso(item.last_update_time),
    tags: kvRecord(item.tags),
  }
}

function formatRun(item: z.infer<typeof Run>) {
  const metrics: Record<string, number> = {}
  for (const metric of item.data?.metrics ?? []) metrics[metric.key] = metric.value
  return {
    runId: item.info.run_id,
    experimentId: item.info.experiment_id,
    name: item.info.run_name ?? '',
    status: item.info.status ?? '',
    userId: item.info.user_id ?? '',
    lifecycleStage: item.info.lifecycle_stage ?? '',
    startedAt: millisToIso(item.info.start_time),
    endedAt: millisToIso(item.info.end_time),
    artifactUri: item.info.artifact_uri ?? '',
    metrics,
    params: kvRecord(item.data?.params),
    tags: kvRecord(item.data?.tags),
  }
}

function formatModelVersion(item: z.infer<typeof ModelVersion>) {
  return {
    name: item.name,
    version: item.version,
    stage: item.current_stage ?? '',
    status: item.status ?? '',
    runId: item.run_id ?? '',
    userId: item.user_id ?? '',
    description: clip(item.description, 500),
    createdAt: millisToIso(item.creation_timestamp),
    updatedAt: millisToIso(item.last_updated_timestamp),
    tags: kvRecord(item.tags),
  }
}

function formatRegisteredModel(item: z.infer<typeof RegisteredModel>) {
  return {
    name: item.name,
    userId: item.user_id ?? '',
    description: clip(item.description, 500),
    createdAt: millisToIso(item.creation_timestamp),
    updatedAt: millisToIso(item.last_updated_timestamp),
    latestVersions: (item.latest_versions ?? []).map(ver => ({
      version: ver.version,
      stage: ver.current_stage ?? '',
      status: ver.status ?? '',
      runId: ver.run_id ?? '',
    })),
    tags: kvRecord(item.tags),
  }
}

/** Paginate MLflow POST search endpoints whose `page_token` travels in the JSON body. */
async function listPostCursor<T>(
  context: AppContext,
  path: string,
  baseBody: Readonly<Record<string, JsonValue>>,
  schema: z.ZodType<{ readonly items: readonly T[]; readonly nextToken: string | null | undefined }>,
  limit: number,
): Promise<{ readonly items: readonly T[]; readonly more: boolean }> {
  const items: T[] = []
  let pageToken: string | undefined
  for (;;) {
    const pageSize = Math.min(100, Math.max(1, limit - items.length))
    const body: Record<string, JsonValue> = {
      ...baseBody,
      max_results: pageSize,
      ...pageToken === undefined ? {} : { page_token: pageToken },
    }
    const page = await context.http.json(schema, { method: 'POST', path, json: body })
    items.push(...page.items)
    const nextToken = page.nextToken ?? undefined
    const hasNext = nextToken !== undefined && nextToken !== ''
    if (items.length >= limit) {
      return { items: items.slice(0, limit), more: hasNext || items.length > limit }
    }
    if (!hasNext || page.items.length === 0) {
      return { items, more: false }
    }
    pageToken = nextToken
  }
}

const tagInput = z.object({
  key: z.string().min(1).max(250).describe('Tag key'),
  value: z.string().max(5_000).describe('Tag value'),
}).strict()

const viewType = z.enum(['ACTIVE_ONLY', 'DELETED_ONLY', 'ALL']).default('ACTIVE_ONLY')

const formatTagsPreview = (tags: readonly z.infer<typeof tagInput>[]): string => (
  tags.length === 0 ? '' : `\nTags:\n${tags.map(tag => `  ${tag.key}=${tag.value}`).join('\n')}`
)

const mlflowOperations: readonly OperationDefinition[] = [
  operation({
    id: 'experiments.search',
    title: { en: 'Search experiments', zh: '搜索实验' },
    description: 'Search MLflow experiments with an optional filter expression and ordering. Returns experiment ids, names, stages, dates, and tags.',
    effect: 'read',
    input: z.object({
      filter: z.string().min(1).max(1_000).optional().describe('MLflow experiment filter string, such as name LIKE \'%vision%\''),
      viewType: viewType.describe('Whether to return active, deleted, or all experiments'),
      orderBy: z.array(z.string().min(1)).max(5).optional().describe('Ordering clauses, such as ["last_update_time DESC"]'),
    }).strict(),
    async run(context, input) {
      const baseBody: Record<string, JsonValue> = {
        view_type: input.viewType,
        ...input.filter === undefined ? {} : { filter: input.filter },
        ...input.orderBy === undefined ? {} : { order_by: input.orderBy },
      }
      const pageSchema = SearchExperimentsResponse.transform(res => ({ items: res.experiments, nextToken: res.next_page_token }))
      const { items, more } = await listPostCursor(context, 'api/2.0/mlflow/experiments/search', baseBody, pageSchema, context.maxItems)
      return { more, data: items.map(formatExperiment) }
    },
  }),
  operation({
    id: 'experiments.get',
    title: { en: 'Read an experiment', zh: '查看实验详情' },
    description: 'Fetch metadata, artifact location, lifecycle stage, and tags for one MLflow experiment by id.',
    effect: 'read',
    input: z.object({
      experimentId: z.string().min(1).max(128).describe('MLflow experiment id'),
    }).strict(),
    async run({ http }, input) {
      const { experiment } = await http.json(GetExperimentResponse, {
        path: 'api/2.0/mlflow/experiments/get',
        query: { experiment_id: input.experimentId },
      })
      return { data: formatExperiment(experiment) }
    },
  }),
  operation({
    id: 'experiments.create',
    title: { en: 'Create an experiment', zh: '创建实验' },
    description: 'Create a new MLflow experiment with a unique name, optional artifact location, and optional tags.',
    effect: 'write',
    input: z.object({
      name: z.string().min(1).max(256).describe('Unique experiment name'),
      artifactLocation: z.string().min(1).max(1_000).optional().describe('Optional URI where run artifacts are stored'),
      tags: z.array(tagInput).max(32).default([]).describe('Optional key-value tags'),
    }).strict(),
    preview: input => [
      `Create MLflow experiment "${input.name}"`,
      ...input.artifactLocation === undefined ? [] : [`Artifact location: ${input.artifactLocation}`],
    ].join('\n') + formatTagsPreview(input.tags),
    async run({ http }, input) {
      const result = await http.json(CreateExperimentResponse, {
        method: 'POST',
        path: 'api/2.0/mlflow/experiments/create',
        json: {
          name: input.name,
          ...input.artifactLocation === undefined ? {} : { artifact_location: input.artifactLocation },
          ...input.tags.length === 0 ? {} : { tags: input.tags },
        },
      })
      return { data: { experimentId: result.experiment_id, name: input.name } }
    },
  }),
  operation({
    id: 'runs.search',
    title: { en: 'Search runs', zh: '搜索运行记录' },
    description: 'Search runs across one or more MLflow experiments with optional metric/parameter filter and ordering.',
    effect: 'read',
    input: z.object({
      experimentIds: z.array(z.string().min(1)).min(1).max(50).describe('One or more experiment ids to search'),
      filter: z.string().min(1).max(2_000).optional().describe('MLflow run filter string, such as metrics.accuracy > 0.9'),
      viewType: viewType.describe('Whether to return active, deleted, or all runs'),
      orderBy: z.array(z.string().min(1)).max(5).optional().describe('Ordering clauses, such as ["metrics.accuracy DESC"]'),
    }).strict(),
    async run(context, input) {
      const baseBody: Record<string, JsonValue> = {
        experiment_ids: input.experimentIds,
        run_view_type: input.viewType,
        ...input.filter === undefined ? {} : { filter: input.filter },
        ...input.orderBy === undefined ? {} : { order_by: input.orderBy },
      }
      const pageSchema = SearchRunsResponse.transform(res => ({ items: res.runs, nextToken: res.next_page_token }))
      const { items, more } = await listPostCursor(context, 'api/2.0/mlflow/runs/search', baseBody, pageSchema, context.maxItems)
      return { more, data: items.map(formatRun) }
    },
  }),
  operation({
    id: 'runs.get',
    title: { en: 'Read a run', zh: '查看运行详情' },
    description: 'Read one MLflow run by id, including its status, timestamps, metrics, parameters, tags, and artifact URI.',
    effect: 'read',
    input: z.object({
      runId: z.string().min(1).max(128).describe('MLflow run id'),
    }).strict(),
    async run({ http }, input) {
      const { run } = await http.json(SingleRunResponse, {
        path: 'api/2.0/mlflow/runs/get',
        query: { run_id: input.runId },
      })
      return { data: formatRun(run) }
    },
  }),
  operation({
    id: 'runs.create',
    title: { en: 'Create a run', zh: '创建运行记录' },
    description: 'Start a new MLflow run inside an experiment with an optional display name and tags.',
    effect: 'write',
    input: z.object({
      experimentId: z.string().min(1).max(128).describe('Experiment id that owns the new run'),
      runName: z.string().min(1).max(256).optional().describe('Human-readable run name'),
      tags: z.array(tagInput).max(32).default([]).describe('Optional key-value tags'),
    }).strict(),
    preview: input => [
      `Create MLflow run in experiment ${input.experimentId}`,
      ...input.runName === undefined ? [] : [`Run name: ${input.runName}`],
    ].join('\n') + formatTagsPreview(input.tags),
    async run({ http }, input) {
      const { run } = await http.json(SingleRunResponse, {
        method: 'POST',
        path: 'api/2.0/mlflow/runs/create',
        json: {
          experiment_id: input.experimentId,
          start_time: Date.now(),
          ...input.runName === undefined ? {} : { run_name: input.runName },
          ...input.tags.length === 0 ? {} : { tags: input.tags },
        },
      })
      return { data: formatRun(run) }
    },
  }),
  operation({
    id: 'runs.log-metric',
    title: { en: 'Log a metric', zh: '记录指标' },
    description: 'Record a numeric metric value at a step for an existing MLflow run.',
    effect: 'write',
    input: z.object({
      runId: z.string().min(1).max(128).describe('MLflow run id'),
      key: z.string().min(1).max(250).describe('Metric name'),
      value: z.number().describe('Numeric metric value'),
      step: z.number().int().min(0).default(0).describe('Training step or epoch number'),
    }).strict(),
    preview: input => `Log metric on MLflow run ${input.runId}\n${input.key} = ${input.value} (step ${input.step})`,
    async run({ http }, input) {
      const timestamp = Date.now()
      await http.json(EmptyObject, {
        method: 'POST',
        path: 'api/2.0/mlflow/runs/log-metric',
        json: { run_id: input.runId, key: input.key, value: input.value, timestamp, step: input.step },
      })
      return {
        data: { runId: input.runId, key: input.key, value: input.value, step: input.step, timestamp: new Date(timestamp).toISOString() },
      }
    },
  }),
  operation({
    id: 'runs.log-parameter',
    title: { en: 'Log a parameter', zh: '记录参数' },
    description: 'Record a hyperparameter key-value pair on an existing MLflow run.',
    effect: 'write',
    input: z.object({
      runId: z.string().min(1).max(128).describe('MLflow run id'),
      key: z.string().min(1).max(250).describe('Parameter name'),
      value: z.string().max(6_000).describe('Parameter value as text'),
    }).strict(),
    preview: input => `Log parameter on MLflow run ${input.runId}\n${input.key} = ${input.value}`,
    async run({ http }, input) {
      await http.json(EmptyObject, {
        method: 'POST',
        path: 'api/2.0/mlflow/runs/log-parameter',
        json: { run_id: input.runId, key: input.key, value: input.value },
      })
      return { data: { runId: input.runId, key: input.key, value: input.value } }
    },
  }),
  operation({
    id: 'models.search',
    title: { en: 'Search registered models', zh: '搜索已注册模型' },
    description: 'Search models in the MLflow Model Registry across pages and return descriptions, tags, and latest versions.',
    effect: 'read',
    input: z.object({
      filter: z.string().min(1).max(1_000).optional().describe('Model Registry filter, such as name LIKE \'%fraud%\''),
      orderBy: z.array(z.string().min(1)).max(5).optional().describe('Ordering clauses, such as ["last_updated_timestamp DESC"]'),
    }).strict(),
    async run({ http, maxItems }, input) {
      const { items, more } = await http.list(
        body => SearchRegisteredModelsResponse.parse(body).registered_models,
        {
          path: 'api/2.0/mlflow/registered-models/search',
          query: {
            max_results: Math.min(100, maxItems),
            filter: input.filter,
            order_by: input.orderBy,
          },
        },
        PAGE_TOKEN_STYLE,
        maxItems,
      )
      return { more, data: items.map(formatRegisteredModel) }
    },
  }),
  operation({
    id: 'model-versions.search',
    title: { en: 'Search model versions', zh: '搜索模型版本' },
    description: 'Search registered model versions across pages, optionally filtered by model name or run id.',
    effect: 'read',
    input: z.object({
      filter: z.string().min(1).max(1_000).optional().describe('Version filter, such as name=\'fraud-detector\''),
      orderBy: z.array(z.string().min(1)).max(5).optional().describe('Ordering clauses, such as ["creation_timestamp DESC"]'),
    }).strict(),
    async run({ http, maxItems }, input) {
      const { items, more } = await http.list(
        body => SearchModelVersionsResponse.parse(body).model_versions,
        {
          path: 'api/2.0/mlflow/model-versions/search',
          query: {
            max_results: Math.min(100, maxItems),
            filter: input.filter,
            order_by: input.orderBy,
          },
        },
        PAGE_TOKEN_STYLE,
        maxItems,
      )
      return { more, data: items.map(formatModelVersion) }
    },
  }),
]

const MODEL_VERSION_EVENT_FIELDS = {
  model: { en: 'Model name', zh: '模型名称' },
  version: { en: 'Version', zh: '版本号' },
  stage: { en: 'Stage', zh: '阶段' },
  status: { en: 'Status', zh: '状态' },
  runId: { en: 'Run id', zh: '运行编号' },
} as const satisfies Record<string, LocalText>

const mlflowEvents: EventSource = {
  triggers: [{
    id: 'model-version.created',
    title: { en: 'A model version is registered', zh: '注册了新模型版本' },
    fields: MODEL_VERSION_EVENT_FIELDS,
  }],
  async poll(context, cursor) {
    const { items } = await context.http.list(
      body => SearchModelVersionsResponse.parse(body).model_versions,
      {
        path: 'api/2.0/mlflow/model-versions/search',
        query: { max_results: 50, order_by: ['creation_timestamp DESC'] },
      },
      PAGE_TOKEN_STYLE,
      200,
    )
    if (cursor === undefined) {
      const newest = items.reduce((max, item) => Math.max(max, item.creation_timestamp ?? 0), 0)
      return { events: [], cursor: String(newest > 0 ? newest : Date.now()) }
    }
    const since = Number(cursor)
    const threshold = Number.isFinite(since) ? since : 0
    const created = items
      .filter(item => (item.creation_timestamp ?? 0) > threshold)
      .sort((left, right) => (left.creation_timestamp ?? 0) - (right.creation_timestamp ?? 0))
    const events: AppEvent[] = created.map((item) => {
      const actor = (item.user_id ?? '').trim()
      return {
        id: `model-version.created/${item.name}/${item.version}`,
        trigger: 'model-version.created',
        title: `${item.name} v${item.version}`,
        subject: `${item.name}@${item.version}`,
        at: item.creation_timestamp ?? Date.now(),
        ...actor === '' ? {} : { actor },
        data: {
          model: item.name,
          version: item.version,
          stage: item.current_stage ?? '',
          status: item.status ?? '',
          runId: item.run_id ?? '',
        },
      }
    })
    const nextCursor = created.length === 0 ? cursor : String(created.at(-1)?.creation_timestamp ?? threshold)
    return { events, cursor: nextCursor }
  },
}

async function checkMlflow({ http }: AppContext): Promise<CheckResult> {
  await http.json(SearchExperimentsResponse, {
    method: 'POST',
    path: 'api/2.0/mlflow/experiments/search',
    json: { max_results: 1 },
  })
  const versionResponse = await http.send({ path: 'version', headers: { accept: 'text/plain' }, accept: [404] })
  const rawVersion = versionResponse.status === 200 ? versionResponse.text().trim() : ''
  const version = /^[\w.+-]{1,40}$/u.test(rawVersion) ? rawVersion : undefined
  return {
    account: version === undefined ? 'MLflow' : `MLflow ${version}`,
    ...version === undefined ? {} : { version },
  }
}

const RUN_STATE: StateField = {
  field: 'status',
  values: {
    RUNNING: { label: { en: 'Running', zh: '运行中' }, tone: 'active' },
    FINISHED: { label: { en: 'Finished', zh: '已完成' }, tone: 'good' },
    FAILED: { label: { en: 'Failed', zh: '失败' }, tone: 'bad' },
    SCHEDULED: { label: { en: 'Scheduled', zh: '排队中' }, tone: 'neutral' },
    KILLED: { label: { en: 'Killed', zh: '已终止' }, tone: 'warning' },
  },
}

const VERSION_STATE: StateField = {
  field: 'status',
  values: {
    READY: { label: { en: 'Ready', zh: '就绪' }, tone: 'good' },
    PENDING_REGISTRATION: { label: { en: 'Pending', zh: '注册中' }, tone: 'active' },
    FAILED_REGISTRATION: { label: { en: 'Failed', zh: '失败' }, tone: 'bad' },
  },
}

const presentation: AppPresentation = {
  accent: '#0194e2',
  views: [
    {
      id: 'experiments',
      title: { en: 'Experiments', zh: '实验' },
      operation: 'experiments.search',
      input: {},
      empty: { en: 'No experiments', zh: '暂无实验' },
    },
    {
      id: 'models',
      title: { en: 'Models', zh: '注册模型' },
      operation: 'models.search',
      input: {},
      empty: { en: 'No registered models', zh: '暂无已注册模型' },
    },
    {
      id: 'versions',
      title: { en: 'Model versions', zh: '模型版本' },
      operation: 'model-versions.search',
      input: {},
      empty: { en: 'No model versions', zh: '暂无模型版本' },
    },
  ],
  results: {
    'experiments.search': { kind: 'items', title: 'name', details: ['experimentId', 'lifecycleStage'], at: 'updatedAt' },
    'experiments.get': {
      kind: 'table',
      columns: [
        { field: 'experimentId', label: { en: 'ID', zh: '编号' } },
        { field: 'name', label: { en: 'Name', zh: '名称' } },
        { field: 'lifecycleStage', label: { en: 'Stage', zh: '阶段' } },
        { field: 'artifactLocation', label: { en: 'Artifacts', zh: '产物路径' } },
      ],
    },
    'runs.search': { kind: 'items', title: 'name', details: ['runId', 'experimentId'], state: RUN_STATE, person: 'userId', at: 'startedAt' },
    'runs.get': {
      kind: 'table',
      columns: [
        { field: 'runId', label: { en: 'Run ID', zh: '运行编号' } },
        { field: 'name', label: { en: 'Name', zh: '名称' } },
        { field: 'status', label: { en: 'Status', zh: '状态' } },
        { field: 'metrics', label: { en: 'Metrics', zh: '指标' } },
        { field: 'params', label: { en: 'Parameters', zh: '参数' } },
      ],
    },
    'models.search': { kind: 'items', title: 'name', details: ['description'], person: 'userId', at: 'updatedAt' },
    'model-versions.search': { kind: 'items', title: 'name', details: ['version', 'stage'], state: VERSION_STATE, person: 'userId', at: 'createdAt' },
  },
  drafts: {
    'experiments.create': { kind: 'entry', title: 'name', details: ['artifactLocation'] },
    'runs.create': { kind: 'entry', place: 'experimentId', title: 'runName' },
  },
}

/** The MLflow app. */
export const mlflow: AppDefinition = defineApp({
  id: 'mlflow',
  name: 'MLflow',
  summary: { en: 'Track machine-learning experiments, runs, metrics, and registered models', zh: '追踪机器学习实验、运行记录、指标与已注册模型' },
  family: 'ai',
  cost: 'free',
  mark: 'mlflow',
  server: { kind: 'self-hosted', placeholder: 'http://localhost:5000' },
  auth: [
    noAuth(),
    tokenAuth({
      help: {
        en: 'Enter a Bearer token when your MLflow tracking server or reverse proxy requires token authentication.',
        zh: '当 MLflow 追踪服务器或反向代理需要令牌认证时填写 Bearer 令牌。',
      },
    }),
    basicAuth({
      help: {
        en: 'Enter your MLflow user name and password when basic authentication is enabled on the tracking server.',
        zh: '当 MLflow 追踪服务器启用基本认证时填写用户名和密码。',
      },
    }),
  ],
  operations: mlflowOperations,
  events: mlflowEvents,
  presentation,
  examples: [
    { en: 'Find the top five runs by validation accuracy in experiment 1', zh: '在实验 1 中找出验证准确率最高的前五次运行' },
    { en: 'List registered models and their latest versions', zh: '列出已注册模型及其最新版本' },
    { en: 'Log the final loss metric and learning rate for this run', zh: '为这次运行记录最终损失指标和学习率参数' },
  ],
  tested: 'MLflow REST API 2.0 (documentation of December 2026)',
  check: checkMlflow,
})
