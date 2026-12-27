/** Human-approved actions on existing server resources only. */
import { operation } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppRequest, LocalText } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'

const label = z.string().min(1).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u).refine(value => value.trim() !== '')

function requireTarget(condition: boolean, local: LocalText) {
  if (!condition) throw new IntegrationError(local.en, 'INTEGRATION_NOT_ALLOWED', { local })
}

async function submit<T>(context: AppContext, request: AppRequest, schema: z.ZodType<T>): Promise<T> {
  try {
    return await context.http.json(schema, { ...request, method: 'POST' })
  } catch (error: unknown) {
    if (!(error instanceof IntegrationError) || error.code !== 'INTEGRATION_BAD_ANSWER') throw error
    const local = {
      en: 'The service may have completed the action. Check its records before retrying.',
      zh: '服务可能已完成操作，请在重试前查看服务端记录。',
    }
    throw new IntegrationError(local.en, error.code, { local, uncertain: true })
  }
}

/** Creates a new identity on an existing graph without copying settings or starting a run. */
export const createAssistant = operation({
  id: 'assistants.create', effect: 'write', requireApproval: true,
  title: { en: 'Create an assistant on a deployed graph', zh: '基于已部署的图新建助手' },
  description: 'Use resource and graphId from assistants.search and a new name. Requires sign-in and individual approval. Uses graph defaults without copying settings or executing the graph.',
  input: z.strictObject({ resource: z.templateLiteral(['assistant:', z.uuid()]), graphId: label, name: label }),
  preview: ({ resource, graphId, name }) =>
    'LangGraph · Create assistant with graph defaults / 使用图的默认配置新建助手\n' + JSON.stringify({ resource, graphId, name }),
  async run(context, { resource, graphId, name }) {
    const token = context.secret('token')
    requireTarget(Boolean(token?.trim()), {
      en: 'Sign in with permission to create assistants.', zh: '请使用有权创建助手的凭据登录。',
    })
    const id = resource.slice('assistant:'.length)
    const source = await context.http.json(z.object({ assistant_id: z.uuid(), graph_id: label }), {
      path: 'assistants/{id}', params: { id },
    })
    requireTarget(source.assistant_id === id && source.graph_id === graphId, {
      en: 'Refresh the assistant list and verify the selected graph.', zh: '请刷新助手列表并核对所选的图。',
    })
    const created = await submit(context, { path: 'assistants', json: { graph_id: graphId, name } }, z.object({
      assistant_id: z.uuid().refine(value => value !== id && !(token && value.includes(token))),
      graph_id: z.literal(graphId), name: z.literal(name), version: z.number().int(),
    }))
    return { data: [{ assistantId: created.assistant_id, graphId, name, version: created.version }] }
  },
})

/** Only the question goes to the prediction endpoint. The workspace token stays on read requests. */
export const predictChatflow = operation({
  id: 'chatflows.predict', effect: 'send', requireApproval: true,
  title: { en: 'Run a selected chatflow', zh: '运行选定的对话流程' },
  description: 'Send one question to a trusted deployed CHATFLOW. Use workflow (UUID) and name from workflows.list. Requires a flow key and individual approval. The flow can use paid models and tools.',
  input: z.strictObject({
    workflow: z.uuid(), name: label, question: z.string().min(1).refine(value => value.trim() !== '' && !/\p{Bidi_Control}/u.test(value)),
  }),
  preview: ({ workflow, name, question }) =>
    'Flowise · Run once. Tools may take actions and incur charges. / 运行一次，可能调用工具、执行外部操作并产生费用。\n' +
    JSON.stringify({ workflow, name, question }),
  async run(context, { workflow, name, question }) {
    const flowKey = context.secret('flowKey')
    const workspace = context.secret('token')
    requireTarget(Boolean(flowKey?.trim()) && flowKey !== workspace, {
      en: 'Set a separate prediction key for this chatflow in the connection.', zh: '请在连接中为此对话流程填写单独的预测密钥。',
    })
    const target = await context.http.json(z.object({
      id: z.uuid(), name: label, deployed: z.boolean().nullish(), type: z.string().nullish(),
    }), { path: 'api/v1/chatflows/{id}', params: { id: workflow } })
    requireTarget(target.id === workflow && target.name === name && target.deployed === true && target.type === 'CHATFLOW', {
      en: 'Refresh the list and select a deployed CHATFLOW with the same ID and name.',
      zh: '请刷新列表并选择 ID 和名称相符的已部署 CHATFLOW。',
    })
    const keys = [flowKey, workspace]
    const answer = await submit(context, {
      path: 'api/v1/prediction/{id}', params: { id: workflow }, json: { question, streaming: false },
    }, z.object({ text: z.string().min(1).refine(value => !keys.some(key => key && value.includes(key))) }))
    return { data: { workflow, text: answer.text } }
  },
})
