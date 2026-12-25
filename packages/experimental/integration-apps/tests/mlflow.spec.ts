import type { DraftView, ResultView } from '@moonweaveai/orsus-experimental-integrations'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { mlflow } from '../src/apps/mlflow.ts'
import { appContext, appServer, run, type Answer, type Received } from './support/app-server.ts'

const TOKEN = 'mlflow-secret-token'

const sampleExperiment = (id: string, name: string) => ({
  experiment_id: id,
  name,
  artifact_location: `s3://mlflow/artifacts/${id}`,
  lifecycle_stage: 'active',
  creation_time: 1_700_000_000_000,
  last_update_time: 1_700_000_500_000,
  tags: [{ key: 'team', value: 'ml' }],
})

const sampleRun = (runId: string, experimentId = '1') => ({
  info: {
    run_id: runId,
    run_name: `run-${runId}`,
    experiment_id: experimentId,
    user_id: 'ada',
    status: 'FINISHED',
    start_time: 1_700_001_000_000,
    end_time: 1_700_002_000_000,
    artifact_uri: `s3://mlflow/artifacts/${experimentId}/${runId}`,
    lifecycle_stage: 'active',
  },
  data: {
    metrics: [{ key: 'accuracy', value: 0.94, timestamp: 1_700_002_000_000, step: 10 }],
    params: [{ key: 'lr', value: '0.001' }],
    tags: [{ key: 'mlflow.runName', value: `run-${runId}` }],
  },
})

const sampleModelVersion = (name: string, version: string, createdAt: number, userId = 'ada') => ({
  name,
  version,
  creation_timestamp: createdAt,
  last_updated_timestamp: createdAt,
  user_id: userId,
  current_stage: 'Production',
  description: 'Release candidate',
  run_id: 'run-1',
  status: 'READY',
  tags: [{ key: 'env', value: 'prod' }],
})

function protectedRoutes(routes: (request: Received) => Answer | undefined): (request: Received) => Answer | undefined {
  return request => request.headers['authorization'] === `Bearer ${TOKEN}`
    ? routes(request)
    : { status: 401, json: { error_code: 'UNAUTHENTICATED' } }
}

describe('mlflow', () => {
  it('satisfies the app definition contract', () => {
    expect(mlflow.id).toBe('mlflow')
    expect(mlflow.cost).toBe('free')
    expect(mlflow.operations.length).toBeGreaterThanOrEqual(5)
    expect(mlflow.operations.length).toBeLessThanOrEqual(10)
    for (const op of mlflow.operations) {
      expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
      if (op.effect !== 'read') expect(typeof op.preview).toBe('function')
    }
  })

  it('checks sign-in, reads the version, and refuses invalid tokens with 401', async () => {
    const server = await appServer(protectedRoutes(({ method, path }) => {
      if (method === 'POST' && path === '/api/2.0/mlflow/experiments/search') return { json: { experiments: [] } }
      if (method === 'GET' && path === '/version') return { body: '3.19.0' }
      return undefined
    }))
    await expect(mlflow.check(appContext(mlflow, { baseUrl: server.url, method: 'token', values: { token: TOKEN } }))).resolves.toEqual({
      account: 'MLflow 3.19.0',
      version: '3.19.0',
    })
    await expect(mlflow.check(appContext(mlflow, { baseUrl: server.url, method: 'token', values: { token: 'wrong' } }))).rejects.toMatchObject({
      problem: 'signed-out',
      status: 401,
    })
  })

  it('pages registered models and experiments across two pages with more, reads experiments/runs/versions, and reports 404', async () => {
    const server = await appServer(({ method, path, query, body }) => {
      if (method === 'GET' && path === '/api/2.0/mlflow/registered-models/search') {
        const token = query.get('page_token')
        if (token === null) {
          return {
            json: {
              registered_models: [
                { name: 'fraud-v1', creation_timestamp: 1_700_000_000_000, latest_versions: [sampleModelVersion('fraud-v1', '1', 1_700_000_000_000)] },
                { name: 'fraud-v2', creation_timestamp: 1_700_000_100_000 },
              ],
              next_page_token: 'page-2',
            },
          }
        }
        return {
          json: {
            registered_models: [{ name: 'fraud-v3', creation_timestamp: 1_700_000_200_000 }],
            next_page_token: 'page-3',
          },
        }
      }
      if (method === 'GET' && path === '/api/2.0/mlflow/model-versions/search') {
        return { json: { model_versions: [sampleModelVersion('fraud-v1', '1', 1_700_000_000_000)] } }
      }
      if (method === 'POST' && path === '/api/2.0/mlflow/experiments/search') {
        const parsed = JSON.parse(body.toString()) as { readonly page_token?: string }
        if (parsed.page_token === undefined) {
          return { json: { experiments: [sampleExperiment('1', 'vision'), sampleExperiment('2', 'nlp')], next_page_token: 'exp-2' } }
        }
        return { json: { experiments: [sampleExperiment('3', 'audio')], next_page_token: 'exp-3' } }
      }
      if (method === 'GET' && path === '/api/2.0/mlflow/experiments/get') {
        if (query.get('experiment_id') === 'missing') return { status: 404, json: { error_code: 'RESOURCE_DOES_NOT_EXIST' } }
        return { json: { experiment: sampleExperiment('1', 'vision') } }
      }
      if (method === 'POST' && path === '/api/2.0/mlflow/runs/search') {
        return { json: { runs: [sampleRun('r1')] } }
      }
      if (method === 'GET' && path === '/api/2.0/mlflow/runs/get') {
        if (query.get('run_id') === 'missing') return { status: 404, json: { error_code: 'RESOURCE_DOES_NOT_EXIST' } }
        return { json: { run: sampleRun('r1') } }
      }
      return undefined
    })

    const context = appContext(mlflow, { baseUrl: server.url, maxItems: 3 })

    const models = await run(mlflow, 'models.search', { filter: "name LIKE 'fraud%'" }, context)
    expect(models.more).toBe(true)
    expect(models.data).toHaveLength(3)
    const modelTokens = server.received.filter(r => r.path === '/api/2.0/mlflow/registered-models/search').map(r => r.query.get('page_token'))
    expect(modelTokens).toEqual([null, 'page-2'])

    const versions = await run(mlflow, 'model-versions.search', { filter: "name='fraud-v1'" }, context)
    expect(versions.more).toBe(false)
    expect(versions.data).toMatchObject([{ name: 'fraud-v1', version: '1', stage: 'Production', status: 'READY' }])

    const experiments = await run(mlflow, 'experiments.search', {}, context)
    expect(experiments.more).toBe(true)
    expect(experiments.data).toHaveLength(3)

    const experiment = await run(mlflow, 'experiments.get', { experimentId: '1' }, context)
    expect(experiment.data).toMatchObject({ experimentId: '1', name: 'vision', tags: { team: 'ml' } })
    await expect(run(mlflow, 'experiments.get', { experimentId: 'missing' }, context)).rejects.toMatchObject({ problem: 'not-found', status: 404 })

    const runs = await run(mlflow, 'runs.search', { experimentIds: ['1'], filter: 'metrics.accuracy > 0.9' }, context)
    expect(runs.more).toBe(false)
    expect(runs.data).toMatchObject([{ runId: 'r1', metrics: { accuracy: 0.94 }, params: { lr: '0.001' } }])

    const gotRun = await run(mlflow, 'runs.get', { runId: 'r1' }, context)
    expect(gotRun.data).toMatchObject({ runId: 'r1', name: 'run-r1', status: 'FINISHED' })
    await expect(run(mlflow, 'runs.get', { runId: 'missing' }, context)).rejects.toMatchObject({ problem: 'not-found', status: 404 })
  })

  it('previews and sends every write operation with exact payloads, and rejects unknown response formats', async () => {
    const server = await appServer(({ method, path }) => {
      if (method === 'POST' && path === '/api/2.0/mlflow/experiments/create') return { json: { experiment_id: '7' } }
      if (method === 'POST' && path === '/api/2.0/mlflow/runs/create') return { json: { run: sampleRun('r9', '7') } }
      if (method === 'POST' && path === '/api/2.0/mlflow/runs/log-metric') return { json: {} }
      if (method === 'POST' && path === '/api/2.0/mlflow/runs/log-parameter') return { json: {} }
      if (method === 'GET' && path === '/api/2.0/mlflow/experiments/get') return { json: { wrong: true } }
      return undefined
    })
    const context = appContext(mlflow, { baseUrl: server.url })

    const createdExp = await run(mlflow, 'experiments.create', {
      name: 'embeddings-eval',
      artifactLocation: 's3://mlflow/eval',
      tags: [{ key: 'owner', value: 'ada' }],
    }, context)
    expect(createdExp.preview).toBe('Create MLflow experiment "embeddings-eval"\nArtifact location: s3://mlflow/eval\nTags:\n  owner=ada')
    expect(createdExp.data).toEqual({ experimentId: '7', name: 'embeddings-eval' })

    const createdRun = await run(mlflow, 'runs.create', {
      experimentId: '7',
      runName: 'baseline',
      tags: [{ key: 'git', value: 'abc123' }],
    }, context)
    expect(createdRun.preview).toBe('Create MLflow run in experiment 7\nRun name: baseline\nTags:\n  git=abc123')
    expect(createdRun.data).toMatchObject({ runId: 'r9', experimentId: '7' })

    const loggedMetric = await run(mlflow, 'runs.log-metric', { runId: 'r9', key: 'loss', value: 0.125, step: 4 }, context)
    expect(loggedMetric.preview).toBe('Log metric on MLflow run r9\nloss = 0.125 (step 4)')
    expect(loggedMetric.data).toMatchObject({ runId: 'r9', key: 'loss', value: 0.125, step: 4 })

    const loggedParam = await run(mlflow, 'runs.log-parameter', { runId: 'r9', key: 'batch_size', value: '32' }, context)
    expect(loggedParam.preview).toBe('Log parameter on MLflow run r9\nbatch_size = 32')
    expect(loggedParam.data).toEqual({ runId: 'r9', key: 'batch_size', value: '32' })

    expect(server.received.map(req => [req.method, req.path])).toEqual([
      ['POST', '/api/2.0/mlflow/experiments/create'],
      ['POST', '/api/2.0/mlflow/runs/create'],
      ['POST', '/api/2.0/mlflow/runs/log-metric'],
      ['POST', '/api/2.0/mlflow/runs/log-parameter'],
    ])
    expect(JSON.parse(server.received[0]?.body.toString() ?? '{}')).toEqual({
      name: 'embeddings-eval',
      artifact_location: 's3://mlflow/eval',
      tags: [{ key: 'owner', value: 'ada' }],
    })
    expect(JSON.parse(server.received[1]?.body.toString() ?? '{}')).toMatchObject({
      experiment_id: '7',
      run_name: 'baseline',
      tags: [{ key: 'git', value: 'abc123' }],
    })
    expect(JSON.parse(server.received[2]?.body.toString() ?? '{}')).toMatchObject({
      run_id: 'r9',
      key: 'loss',
      value: 0.125,
      step: 4,
    })
    expect(JSON.parse(server.received[3]?.body.toString() ?? '{}')).toEqual({
      run_id: 'r9',
      key: 'batch_size',
      value: '32',
    })

    await expect(run(mlflow, 'experiments.get', { experimentId: '1' }, context)).rejects.toMatchObject({
      code: 'INTEGRATION_BAD_ANSWER',
    })
  })

  it('polls model versions with an empty first call and reports only newer registrations afterwards', async () => {
    let phase = 1
    const server = await appServer(({ method, path }) => {
      if (method === 'GET' && path === '/api/2.0/mlflow/model-versions/search') {
        if (phase === 1) {
          return { json: { model_versions: [sampleModelVersion('fraud', '1', 1_700_000_000_000, 'ada')] } }
        }
        return {
          json: {
            model_versions: [
              sampleModelVersion('fraud', '3', 1_700_000_300_000, 'lin'),
              sampleModelVersion('fraud', '2', 1_700_000_200_000, 'ada'),
              sampleModelVersion('fraud', '1', 1_700_000_000_000, 'ada'),
            ],
          },
        }
      }
      return undefined
    })
    const context = appContext(mlflow, { baseUrl: server.url })
    const first = await mlflow.events?.poll?.(context, undefined)
    expect(first).toEqual({ events: [], cursor: '1700000000000' })

    phase = 2
    const next = await mlflow.events?.poll?.(context, first?.cursor)
    expect(next?.events.map(event => [event.id, event.trigger, event.subject, event.actor])).toEqual([
      ['model-version.created/fraud/2', 'model-version.created', 'fraud@2', 'ada'],
      ['model-version.created/fraud/3', 'model-version.created', 'fraud@3', 'lin'],
    ])
    expect(next?.cursor).toBe('1700000300000')
  })

  it('matches presentation views, result fields, and experiment/run drafts against real MLflow answers', async () => {
    const server = await appServer(({ method, path }) => {
      if (method === 'GET' && path === '/api/2.0/mlflow/registered-models/search') {
        return {
          json: {
            registered_models: [{
              name: 'fraud-v1',
              user_id: 'ada',
              description: 'Detector',
              creation_timestamp: 1_700_000_000_000,
              last_updated_timestamp: 1_700_000_100_000,
              latest_versions: [sampleModelVersion('fraud-v1', '1', 1_700_000_000_000)],
            }],
          },
        }
      }
      if (method === 'GET' && path === '/api/2.0/mlflow/model-versions/search') {
        return { json: { model_versions: [sampleModelVersion('fraud-v1', '1', 1_700_000_000_000)] } }
      }
      if (method === 'POST' && path === '/api/2.0/mlflow/experiments/search') {
        return { json: { experiments: [sampleExperiment('1', 'vision')] } }
      }
      if (method === 'GET' && path === '/api/2.0/mlflow/experiments/get') {
        return { json: { experiment: sampleExperiment('1', 'vision') } }
      }
      if (method === 'POST' && path === '/api/2.0/mlflow/runs/search') {
        return { json: { runs: [sampleRun('r1')] } }
      }
      if (method === 'GET' && path === '/api/2.0/mlflow/runs/get') {
        return { json: { run: sampleRun('r1') } }
      }
      return undefined
    })
    const context = appContext(mlflow, { baseUrl: server.url })
    const presentation = mlflow.presentation
    expect(presentation).toBeDefined()
    if (presentation === undefined) return
    expect(presentation.accent).toBe('#0194e2')

    const resultFields = (view: ResultView): readonly string[] => {
      switch (view.kind) {
        case 'items':
          return [
            view.title, ...(view.details ?? []),
            ...(view.state === undefined ? [] : [view.state.field]),
            ...(view.person === undefined ? [] : [view.person]),
            ...(view.at === undefined ? [] : [view.at]),
          ]
        case 'table':
          return (view.columns ?? []).map(col => col.field)
        default:
          return []
      }
    }
    const draftFields = (draft: DraftView): readonly string[] => {
      switch (draft.kind) {
        case 'entry': return [draft.title, ...(draft.place === undefined ? [] : [draft.place]), ...(draft.details ?? [])]
        default: return []
      }
    }

    for (const view of presentation.views) {
      const out = await run(mlflow, view.operation, view.input, context)
      expect(Array.isArray(out.data) && out.data.length > 0).toBe(true)
    }

    const sampleInputs: Readonly<Record<string, unknown>> = {
      'experiments.search': {},
      'experiments.get': { experimentId: '1' },
      'runs.search': { experimentIds: ['1'] },
      'runs.get': { runId: 'r1' },
      'models.search': {},
      'model-versions.search': {},
    }
    for (const [opId, view] of Object.entries(presentation.results)) {
      const out = await run(mlflow, opId, sampleInputs[opId], context)
      const row = (Array.isArray(out.data) ? out.data[0] : out.data) as Record<string, unknown>
      for (const field of resultFields(view)) {
        expect(row[field], `${opId} missing ${field}`).toBeDefined()
      }
    }

    expect(Object.keys(presentation.drafts ?? {}).toSorted()).toEqual(['experiments.create', 'runs.create'])
    for (const [opId, draft] of Object.entries(presentation.drafts ?? {})) {
      const op = mlflow.operations.find(item => item.id === opId)
      if (op === undefined) throw new Error(opId)
      const schema = z.toJSONSchema(op.input, { io: 'input' }) as { properties?: Record<string, unknown> }
      for (const field of draftFields(draft)) {
        expect(schema.properties?.[field], `${opId} draft missing ${field}`).toBeDefined()
      }
    }
  })
})
