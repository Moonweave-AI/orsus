/** Authenticated workload summaries and approval-gated dispatch of a preconfigured Nomad job. */
import { defineApp, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type {
  AppContext, AppDefinition, AuthField, AuthMethod, LocalText, OperationDefinition,
} from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'

type Workload = { id: string; name: string; status: string }
type Reader = (context: AppContext) => Promise<{ rows: Workload[]; more?: boolean }>
const text = z.string().min(1)
const name = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/u)

function auth(help: LocalText, options: { header?: string; prefix?: string; field?: AuthField } = {}): AuthMethod {
  const method = tokenAuth({ help, ...options })
  return {
    ...method,
    fields: options.field ? [...method.fields, options.field] : method.fields,
    async authorize(request, values) {
      if (new URL(request.url).protocol !== 'https:' || !values['token']?.trim()) {
        throw new IntegrationError('Compute connections require HTTPS and a token.', 'INTEGRATION_INVALID_INPUT')
      }
      const signed = await method.authorize(request, values)
      if (options.field?.key !== 'user') return signed
      const user = values['user']
      if (!user?.trim()) throw new IntegrationError('A Slurm user is required.', 'INTEGRATION_INVALID_INPUT')
      return { ...signed, headers: { ...signed.headers, 'x-slurm-user-name': user } }
    },
  }
}

function compute(spec: {
  id: string
  label: string
  accent: string
  title: LocalText
  method: AuthMethod
  read: Reader
  base?: string
  dispatch?: OperationDefinition
}): AppDefinition {
  const list = operation({
    id: 'workloads.list', title: spec.title, effect: 'read',
    description: 'List ' + spec.label + ' workload identifiers, names and execution states on the connected server.',
    input: z.strictObject({}),
    async run(context) {
      const result = await spec.read(context)
      return { data: result.rows.slice(0, context.maxItems), more: result.more === true || result.rows.length > context.maxItems }
    },
  })
  return defineApp({
    id: spec.id, name: spec.label, family: 'monitoring', cost: spec.dispatch ? 'metered' : 'free',
    summary: { en: spec.label + ' · ' + spec.title.en, zh: spec.label + ' · ' + spec.title.zh },
    server: { kind: 'self-hosted', placeholder: spec.base ?? 'https://' + spec.id + '.example.org' },
    auth: [spec.method],
    operations: spec.dispatch ? [list, spec.dispatch] : [list],
    presentation: {
      accent: spec.accent,
      views: [{ id: 'workloads', title: spec.title, operation: list.id, input: {}, empty: { en: 'No workloads', zh: '暂无工作负载' } }],
      results: { [list.id]: { kind: 'items', title: 'name', details: ['status', 'id'] } },
    },
    examples: [
      { en: 'List workloads on ' + spec.label, zh: '列出 ' + spec.label + ' 的工作负载' },
      { en: 'Group ' + spec.label + ' workloads by status', zh: '按状态汇总 ' + spec.label + ' 的工作负载' },
    ],
    tested: 'HTTP response fixtures',
    async check(context) {
      await spec.read(context)
      return { account: new URL(context.connection.baseUrl).host }
    },
  })
}

const dispatch = operation({
  id: 'jobs.dispatch', title: { en: 'Dispatch configured job', zh: '调度指定任务' },
  description: 'Dispatch only the configured Nomad parameterized job once, without payload or metadata. Requires approval and may cost money.',
  input: z.strictObject({ job: name }), effect: 'write',
  preview: ({ job }) => 'Nomad · dispatch ' + job + ' once · no payload · compute charges may apply',
  async run(context, { job }) {
    if (job !== context.secret('job')) throw new IntegrationError('Job not configured for dispatch.', 'INTEGRATION_NOT_ALLOWED')
    const result = await context.http.json(z.object({ DispatchedJobID: text }), {
      method: 'POST', path: 'v1/job/{job}/dispatch', params: { job }, json: {},
    })
    return { data: { id: result.DispatchedJobID } }
  },
})

/** Self-hosted execution services with a fixed set of resource queries per connection. */
export const computeApps: AppDefinition[] = [
  compute({
    id: 'kubernetes', label: 'Kubernetes', accent: '#326ce5', title: { en: 'Namespace pods', zh: '命名空间中的 Pod' },
    method: auth({ en: 'Use a token allowed to list pods in this namespace.', zh: '使用有权列出该命名空间 Pod 的令牌。' },
      { field: { key: 'namespace', kind: 'text', label: { en: 'Namespace', zh: '命名空间' } } }),
    async read(context) {
      const namespace = context.secret('namespace')
      if (!namespace || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(namespace)) {
        throw new IntegrationError('Enter a valid Kubernetes namespace.', 'INTEGRATION_INVALID_INPUT')
      }
      const result = await context.http.json(z.object({
        metadata: z.object({ continue: z.string().optional() }),
        items: z.array(z.object({ metadata: z.object({ uid: text, name: text }), status: z.object({ phase: text }) })),
      }), { path: 'api/v1/namespaces/{namespace}/pods', params: { namespace }, query: { limit: context.maxItems } })
      return {
        rows: result.items.map(pod => ({ id: pod.metadata.uid, name: pod.metadata.name, status: pod.status.phase })),
        more: Boolean(result.metadata.continue),
      }
    },
  }),
  compute({
    id: 'docker-engine', label: 'Docker Engine', accent: '#1679c8', title: { en: 'Containers', zh: '容器' },
    base: 'https://docker.example.org/v1.45',
    method: auth({ en: 'Use a read-only TLS proxy token for the versioned Engine API.', zh: '使用带版本号的 Engine API 只读 TLS 代理令牌。' }),
    async read({ http }) {
      const containers = await http.json(z.array(z.object({ Id: text, Names: z.array(text), State: text })), {
        path: 'containers/json', query: { all: true },
      })
      return { rows: containers.map(item => ({ id: item.Id, name: item.Names[0]?.replace(/^\//u, '') ?? item.Id, status: item.State })) }
    },
  }),
  compute({
    id: 'nomad', label: 'Nomad', accent: '#02845a', title: { en: 'Job status and dispatch', zh: '任务状态与调度' },
    method: auth({ en: 'Use an ACL token with list-jobs. For dispatch, allow dispatch-job and specify one payload-free job.', zh: '使用拥有 list-jobs 权限的 ACL 令牌。调度另需 dispatch-job 权限，并指定一个无需参数的任务。' },
      { header: 'x-nomad-token', field: { key: 'job', kind: 'text', required: false, label: { en: 'Allowed job ID (optional)', zh: '允许调度的任务 ID（可选）' } } }),
    dispatch,
    async read({ http }) {
      const jobs = await http.json(z.array(z.object({ ID: text, Name: text, Status: text })), { path: 'v1/jobs' })
      return { rows: jobs.map(job => ({ id: job.ID, name: job.Name, status: job.Status })) }
    },
  }),
  compute({
    id: 'slurm', label: 'Slurm', accent: '#316ca1', title: { en: 'Scheduler jobs', zh: '调度作业' },
    base: 'https://slurm.example.org/slurm/v0.0.46',
    method: auth({ en: 'Use slurmrestd with a versioned Slurm URL and JWT.', zh: '填写带版本号的 slurmrestd 地址和 JWT。' },
      { header: 'x-slurm-user-token', field: { key: 'user', kind: 'text', label: { en: 'Slurm user', zh: 'Slurm 用户名' } } }),
    async read({ http }) {
      const result = await http.json(z.object({
        errors: z.array(z.unknown()).max(0).optional(),
        jobs: z.array(z.object({ job_id: z.int(), name: text, job_state: z.array(text).nonempty() })),
      }), { path: 'jobs/' })
      return { rows: result.jobs.map(job => ({ id: String(job.job_id), name: job.name, status: job.job_state.join(', ') })) }
    },
  }),
  compute({
    id: 'ray', label: 'Ray', accent: '#147bba', title: { en: 'Ray jobs', zh: 'Ray 作业' },
    method: auth({ en: 'Use a read-only bearer token for a protected dashboard gateway.', zh: '使用受保护的仪表盘网关只读 Bearer 令牌。' }),
    async read({ http }) {
      const jobs = await http.json(z.array(z.object({
        job_id: text.nullish(), submission_id: text.nullish(), status: text,
      })), { path: 'api/jobs' })
      const rows = jobs.map((job) => {
        const id = job.job_id ?? job.submission_id
        if (!id) throw new IntegrationError('Ray returned a job without an identifier.', 'INTEGRATION_BAD_ANSWER')
        return { id, name: job.submission_id ?? id, status: job.status }
      })
      return { rows }
    },
  }),
  compute({
    id: 'jupyterlab', label: 'JupyterLab', accent: '#dc671b', title: { en: 'Running kernels', zh: '运行中的内核' },
    method: auth({ en: 'Use a Jupyter Server token with kernel list access.', zh: '使用有权列出内核的 Jupyter Server 令牌。' }, { prefix: 'token ' }),
    async read({ http }) {
      const kernels = await http.json(z.array(z.object({ id: text, name: text, execution_state: text })), { path: 'api/kernels' })
      return { rows: kernels.map(kernel => ({ id: kernel.id, name: kernel.name, status: kernel.execution_state })) }
    },
  }),
]
