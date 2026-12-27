/** Pinterest v5 boards and saved Pins, with separate read-only and approval-gated curation connections. */
import { clip, defineApp, operation, tokenAuth } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, AppHttp, AppRequest, LocalText } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'

const label = (en: string, zh: string): LocalText => ({ en, zh })
const id = z.string().regex(/^\d+$/u)
const bookmark = z.string().min(1).optional()
const privacy = z.enum(['PUBLIC', 'SECRET'])
const board = z.object({
  id, name: z.string().min(1), privacy: z.string().min(1), description: z.string().nullish(), pin_count: z.number().int().nullish(),
})
const pin = z.object({
  id, board_id: id.nullish(), title: z.string().nullish(), description: z.string().nullish(), alt_text: z.string().nullish(),
})
const boards = z.object({ items: z.array(board), bookmark: z.string().nullish() })
const pins = z.object({ items: z.array(pin), bookmark: z.string().nullish() })

function boardRow(item: z.infer<typeof board>) {
  return {
    id: item.id, name: item.name, privacy: item.privacy, pinCount: item.pin_count ?? null, description: clip(item.description, 500),
  }
}

function pinRow(item: z.infer<typeof pin>) {
  return {
    id: item.id, boardId: item.board_id ?? null, title: clip(item.title || item.alt_text || item.id, 200),
    description: clip(item.description, 500), url: `https://www.pinterest.com/pin/${item.id}/`,
  }
}

function page<T>(items: readonly T[], next: string | null | undefined, limit: number) {
  const truncated = items.length > limit
  return {
    data: { items: items.slice(0, limit), bookmark: next ?? null, truncated },
    more: truncated || Boolean(next),
  }
}

const readToken = tokenAuth({
  scopes: ['boards:read', 'pins:read'],
  help: label('Use a Pinterest OAuth access token for the chosen account.', '使用所选账号授权的 Pinterest OAuth 访问令牌。'),
})

async function listBoards({ http, maxItems }: AppContext, cursor?: string) {
  const result = await http.json(boards, { path: 'boards', query: { page_size: Math.min(maxItems, 100), bookmark: cursor } })
  return page(result.items.map(boardRow), result.bookmark, maxItems)
}

function getBoard(http: AppHttp, boardId: string) {
  return http.json(board.extend({ id: z.literal(boardId) }), { path: 'boards/{board}', params: { board: boardId } })
}

async function publish<T>(http: AppHttp, schema: z.ZodType<T>, request: AppRequest) {
  const response = await http.send({ ...request, method: 'POST' })
  const local = label(
    'Pinterest did not confirm this change. Check the board before retrying.',
    'Pinterest 未确认操作结果。请先回读画板，再决定是否重试。',
  )
  const failure = () => new IntegrationError(local.en, 'INTEGRATION_BAD_ANSWER', { local, uncertain: true, problem: 'bad-answer' })
  let data: unknown
  try {
    data = JSON.parse(response.text())
  } catch (error: unknown) {
    void error
    throw failure()
  }
  const result = schema.safeParse(data)
  if (!result.success || (response.status !== 200 && response.status !== 201)) throw failure()
  return result.data
}

const pinView = { kind: 'items', rows: 'items', title: 'title', details: ['description', 'boardId'], url: 'url' } as const
const boardTitle = label('Moodboards', '灵感画板')

/** Connect a member-authorized Pinterest account for board inspection and individually reviewed saves. */
export const pinterest = defineApp({
  id: 'pinterest', name: 'Pinterest', family: 'design', cost: 'own-account', tested: 'Pinterest API v5 HTTP fixtures',
  server: { kind: 'fixed', url: 'https://api.pinterest.com/v5' },
  summary: label('Search your Pins and collect inspiration on moodboards.', '搜索已收藏的 Pin，将灵感收集到画板中。'),
  auth: [
    {
      ...readToken, label: label('Read only', '只读'),
      authorize(request, values) {
        if (request.method !== 'GET') {
          const local = label('Use a curation connection to save Pins or create boards.', '请使用允许整理画板的连接来收藏 Pin 或创建画板。')
          throw new IntegrationError(local.en, 'INTEGRATION_NOT_ALLOWED', { local })
        }
        return readToken.authorize(request, values)
      },
    },
    {
      ...tokenAuth({
        scopes: ['boards:read', 'pins:read', 'boards:write', 'pins:write'],
        help: label('Authorize a test account for board curation. Review each change before sending.',
          '请授权测试账号整理画板。每次发送前都需要确认。'),
      }),
      id: 'curate', label: label('Curate boards', '整理画板'),
    },
  ],
  examples: [
    label('List my Pinterest moodboards and their visibility', '列出我的 Pinterest 灵感画板及其可见范围'),
    label('Find my saved Pins about lighting', '在我的收藏中搜索灯光灵感'),
  ],
  async check(context) {
    await listBoards({ ...context, maxItems: 1 })
    return { account: 'Pinterest', renewal: 'separate' }
  },
  operations: [
    operation({
      id: 'boards.list', title: boardTitle, effect: 'read', input: z.strictObject({ bookmark }),
      description: 'List authorized boards and privacy levels. Pass bookmark to continue.',
      run: (context, input) => listBoards(context, input.bookmark),
    }),
    operation({
      id: 'boards.get', title: label('Read board', '回读画板'), effect: 'read', input: z.strictObject({ boardId: id }),
      description: 'Read a board by ID and check its name, visibility and Pin count.',
      async run({ http }, { boardId }) {
        return { data: boardRow(await getBoard(http, boardId)) }
      },
    }),
    operation({
      id: 'boards.pins', title: label('Pins on a board', '画板中的 Pin'), effect: 'read', input: z.strictObject({ boardId: id, bookmark }),
      description: 'Read the Pins on a moodboard. Pass bookmark to continue.',
      async run({ http, maxItems }, { boardId, bookmark }) {
        const result = await http.json(pins, {
          path: 'boards/{board}/pins', params: { board: boardId }, query: { page_size: Math.min(maxItems, 100), bookmark },
        })
        return page(result.items.map(pinRow), result.bookmark, maxItems)
      },
    }),
    operation({
      id: 'pins.search', title: label('Search your Pins', '搜索已收藏的 Pin'), effect: 'read',
      input: z.strictObject({ query: z.string().trim().min(1).max(500), bookmark }),
      description: 'Search your Pins by keywords or IDs. No visual search. Check truncated for omitted rows.',
      async run({ http, maxItems }, { query, bookmark }) {
        const result = await http.json(pins, { path: 'search/pins', query: { query, bookmark } })
        return page(result.items.map(pinRow), result.bookmark, maxItems)
      },
    }),
    operation({
      id: 'boards.create', title: label('Create moodboard', '创建灵感画板'), effect: 'write', requireApproval: true,
      input: z.strictObject({ name: z.string().trim().min(1).max(180), privacy }),
      description: 'Create one Pinterest board with the explicitly selected visibility. PUBLIC makes the board public.',
      preview: input => `Pinterest · Create ${input.privacy} board · ${JSON.stringify(input.name)}`,
      async run({ http }, input) {
        const result = await publish(http, board.extend({ name: z.literal(input.name), privacy: z.literal(input.privacy) }), {
          path: 'boards', json: input,
        })
        return { data: boardRow(result) }
      },
    }),
    operation({
      id: 'pins.save', title: label('Save Pin', '收藏 Pin'), effect: 'write', requireApproval: true,
      input: z.strictObject({ pinId: id, boardId: id, boardName: z.string().min(1), privacy }),
      description: 'Save one existing Pin to a board. Use the exact destination name, ID and privacy from boards.get.',
      preview: input => `Pinterest · https://www.pinterest.com/pin/${input.pinId}/`
        + ` → ${input.privacy} ${JSON.stringify(input.boardName)} (${input.boardId})`,
      async run({ http }, input) {
        const destination = await getBoard(http, input.boardId)
        if (destination.name !== input.boardName || destination.privacy !== input.privacy) {
          const local = label('The board changed. Check its name and visibility again.', '画板已更改，请重新核对名称和可见范围。')
          throw new IntegrationError(local.en, 'INTEGRATION_INVALID_INPUT', { local })
        }
        const saved = await publish(http, pin.extend({ board_id: z.literal(input.boardId) }), {
          path: 'pins/{pin}/save', params: { pin: input.pinId }, json: { board_id: input.boardId },
        })
        return { data: pinRow(saved) }
      },
    }),
  ],
  presentation: {
    accent: '#bd081c',
    views: [{ id: 'boards', title: boardTitle, operation: 'boards.list', input: {}, empty: label('No visible boards', '暂无可见画板') }],
    results: {
      'boards.list': { kind: 'items', rows: 'items', title: 'name', details: ['privacy', 'pinCount', 'id'] },
      'boards.get': { kind: 'table' }, 'boards.pins': pinView, 'pins.search': pinView,
      'boards.create': { kind: 'table' }, 'pins.save': { kind: 'table' },
    },
    drafts: {
      'boards.create': { kind: 'entry', title: 'name', details: ['privacy'] },
      'pins.save': { kind: 'entry', title: 'pinId', place: 'boardName', details: ['boardId', 'privacy'] },
    },
  },
})
