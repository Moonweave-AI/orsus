/**
 * Channel runs (D5): every agent reply in a channel is a run, a session transcript with tool rows, an optional approval and
 * the reply text. Seeded replies get a deterministic run; a message that mentions an agent starts a live scripted run that
 * may stop for an approval shown in the channel composer, then posts the final reply as a channel message carrying its
 * `runId`. Lands in `client-ui-space-chat` (run viewer through `ui-subagent`).
 */
import { store } from '../core.ts'
import type { ChannelMessage, Id, Text } from '../types.ts'
import { convCore, kit, type Conv, type Item, type Tool } from './conversation.ts'

const { L, uid, now, pushItem, patchItem, toolRow, streamText, wait, decision } = kit
const tx = (x: Text): { en: string; zh: string } => (typeof x === 'string' ? { en: x, zh: x } : x)

type Row = [name: string, target: string, kind: Tool['kind'], summary?: Text]
const RUNS: Record<string, Row[]> = {
  'a-warp': [['read_file', 'build/rc4.log', 'read', L('412 lines', '412 行')], ['shell', 'pnpm build --rc', 'bash'], ['search', 'flaky export', 'search', L('3 matches', '3 处匹配')]],
  'a-weft': [['web_search', 'SSO onboarding interviews', 'search', L('8 results', '8 条结果')], ['web_fetch', 'research/synthesis.md', 'web'], ['read_file', 'notes/interviews.md', 'read', L('96 lines', '96 行')]],
  'a-bobbin': [['read_file', 'ledger/october.csv', 'read', L('1,204 rows', '1,204 行')], ['shell', 'reconcile --dry-run', 'bash'], ['search', 'unmatched payouts', 'search', L('3 items', '3 项')]],
  'a-shuttle': [['read_file', 'queue/open.json', 'read', L('27 tickets', '27 张工单')], ['search', 'refund > $200', 'search', L('1 match', '1 处匹配')]],
  'a-spindle': [['read_file', 'drafts/newsletter.md', 'read', L('64 lines', '64 行')], ['search', 'launch date', 'search', L('2 matches', '2 处匹配')], ['edit_file', 'drafts/newsletter.md', 'edit']],
  'a-heddle': [['read_file', 'metrics/weekly.json', 'read', L('7 days', '7 天')], ['shell', 'python digest.py', 'bash']],
}
const DEFAULT_ROWS: Row[] = [['read_file', 'charter.md', 'read'], ['search', 'recent work', 'search']]

const REPLIES: Record<string, Text> = {
  'a-warp': L('The RC build is green again.\n\n- Re-ran the export tests 20 times, no flake\n- Restarted the pipeline; ETA 12 minutes\n\nI will post here when the artifacts are published.', 'RC 构建又变绿了。\n\n- 导出测试重复运行 20 次，没有再出现不稳定\n- 已重启流水线，预计 12 分钟\n\n产物发布后我会在这里通知。'),
  'a-weft': L('Here is what the sources say.\n\n- Three of five interviewees stall at SSO setup\n- Two named the same competitor\n- Evidence is thin for enterprise: **5 interviews only**\n\nFull notes are in the research page.', '来源里是这样说的。\n\n- 五位受访者中有三位卡在 SSO 配置\n- 两位提到了同一个竞品\n- 企业客户方面证据偏薄：**仅 5 次访谈**\n\n完整笔记在研究页面里。'),
  'a-bobbin': L('Reconciliation is prepared.\n\n- 1,201 of 1,204 rows match\n- 3 payouts need a human to post\n\nI listed them in the ops page.', '对账已准备好。\n\n- 1,204 行中有 1,201 行匹配\n- 3 笔结算需要人工过账\n\n我已把它们列在运营页面里。'),
  'a-shuttle': L('The queue is triaged.\n\n- 26 tickets are routine and answered\n- 1 refund is above the $200 limit, so I left it for a human', '队列已分诊。\n\n- 26 张常规工单已回复\n- 1 笔退款超过 200 美元上限，我留给了人工处理'),
  'a-spindle': L('A draft is ready for your edit.\n\n- Opens with the launch date\n- Two short sections, one call to action', '草稿已备好，等你修改。\n\n- 以发布日期开头\n- 两个简短段落，一个行动号召'),
}
const FALLBACK: Text = L('On it. I read my notes and will report what I find here.', '处理中。我读完了笔记，有发现会在这里汇报。')

/** Prompts that make the agent stop for an approval before it acts outside the Space. */
export const needsApproval = (prompt: string): boolean => /send|email|publish|post|deploy|release|发送|发布|邮件|部署|推送/i.test(prompt)

const runIdFor = (m: ChannelMessage): Id => m.runId ?? `run:${m.id}`
export const runIdOf = runIdFor

function tools(rows: Row[], t0: number): Tool[] {
  return rows.map(([name, target, kind, summary], i) => ({ id: `${t0}-${i}`, kind, name, target, status: 'ok' as const, ms: 140 + i * 230, ...(summary ? { summary } : {}), ...(kind === 'bash' ? { command: target, output: 'ok\n', exit: 0 } : {}), ...(kind === 'read' || kind === 'edit' ? { path: target } : {}) }))
}

const synth = new Map<Id, Conv>()
/** Transcript of an agent reply: the stored live run, or a deterministic run built from the message (kept in memory only). */
export function runConvOf(m: ChannelMessage, channelTitle: Text): Conv {
  const rid = runIdFor(m)
  const stored = convCore.convs[rid]
  if (stored) return stored
  const hit = synth.get(rid)
  if (hit) return hit
  const extra = kit.newExtra('DeepSeek-V4.1')
  extra.flow = { key: rid, kind: 'channel-run', params: { channel: m.channelId, agent: m.authorId, message: m.id } }
  extra.lineage = { parent: { id: m.channelId, title: channelTitle }, children: [] }
  extra.steps = (RUNS[m.authorId] ?? DEFAULT_ROWS).length
  const items: Item[] = [
    { id: rid + '-g', kind: 'tools', at: m.at - 5000, authorId: m.authorId, tools: tools(RUNS[m.authorId] ?? DEFAULT_ROWS, m.at) },
    { id: rid + '-a', kind: 'assistant', at: m.at, authorId: m.authorId, text: m.body },
  ]
  if (m.authorId === 'a-spindle') items.push({ id: rid + '-d', kind: 'deliverables', at: m.at + 1, authorId: m.authorId, files: [], presented: [{ name: 'newsletter-draft.md', kind: 'md', size: '2.1 KB', summary: L('Launch newsletter, first draft', '发布简报初稿') }] })
  const conv = { items, extra }
  synth.set(rid, conv)
  return conv
}

/** Seed one run that waits for an approval in the launch channel, so the composer takeover is visible without typing. */
export function ensureChannelSeed(): void {
  const rid = 'run:seed-approval'
  if (convCore.convs[rid]) return
  const extra = kit.newExtra('DeepSeek-V4.1')
  extra.flow = { key: rid, kind: 'channel-run', params: { channel: 'ch-launch', agent: 'a-warp' } }
  extra.lineage = { parent: { id: 'ch-launch', title: L('#launch', '#发布') }, children: [] }
  const t0 = now() - 25 * 60_000
  const items: Item[] = [
    { id: rid + '-g', kind: 'tools', at: t0, authorId: 'a-warp', tools: tools([['read_file', 'release/notes-2.0.0-rc4.md', 'read', L('38 lines', '38 行')], ['shell', 'pnpm changelog --dry-run', 'bash']], t0) },
    { id: rid + '-a', kind: 'assistant', at: t0 + 4000, authorId: 'a-warp', text: L('The release notes are ready. Publishing them to the public changelog needs your approval.', '发布说明已就绪。发布到公开的更新日志需要你的批准。') },
    { id: rid + '-ap', kind: 'approval', at: t0 + 5000, authorId: 'a-warp', req: { action: L('publish release notes', '发布版本说明'), target: 'changelog.moonloom.dev', command: 'pnpm changelog publish --tag 2.0.0-rc.4', reason: L('Release notes go to a public page. Pushing them is outside the Space, so it needs your approval.', '版本说明会发布到公开页面。这属于 Space 之外的操作，需要你的批准。'), effects: [L('Publishes 2.0.0-rc.4 on the public changelog', '在公开更新日志发布 2.0.0-rc.4'), L('Notifies subscribers by email', '通过邮件通知订阅者')], risk: 'risky', state: 'pending' } },
  ]
  convCore.set(rid, { items, extra })
}

const PUBLISH_EFFECTS: Text[] = [L('Sends the message outside the Space', '把消息发送到 Space 之外'), L('Cannot be recalled once sent', '发送后无法撤回')]

/** Start a live run for `agentId` answering `prompt` in a channel. Resolves when the run ends and its reply is posted. */
export function startAgentRun(channelId: Id, agentId: Id, prompt: string, channelTitle: Text): Promise<void> {
  const rid = `run:${uid('r')}`
  const extra = kit.newExtra('DeepSeek-V4.1')
  extra.flow = { key: rid, kind: 'channel-run', params: { channel: channelId, agent: agentId } }
  extra.lineage = { parent: { id: channelId, title: channelTitle }, children: [] }
  kit.start(rid, [], extra)
  const push = (it: Item): void => { pushItem(rid, { ...it, authorId: agentId } as Item) }
  return kit.drive(rid, async () => {
    const reasoning = uid('r')
    push({ id: reasoning, kind: 'reasoning', live: true, secs: 0, text: L('Reading the message and checking my notes first.', '先读消息并回顾我的笔记。') })
    await wait(rid, 900)
    patchItem<'reasoning'>(rid, reasoning, { live: false, secs: 1 })
    const gid = uid('g')
    push({ id: gid, kind: 'tools', at: now(), tools: [] })
    for (const [name, target, kind, summary] of RUNS[agentId] ?? DEFAULT_ROWS) {
      await toolRow(rid, gid, { id: uid('t'), kind, name, target, status: 'ok', ms: 0, ...(summary ? { summary } : {}), ...(kind === 'bash' ? { command: target, output: '', exit: 0 } : {}), ...(kind === 'read' || kind === 'edit' ? { path: target } : {}) }, async () => wait(rid, 650))
    }
    let reply: Text = REPLIES[agentId] ?? FALLBACK
    if (needsApproval(prompt)) {
      const apid = uid('ap')
      push({ id: apid, kind: 'approval', at: now(), req: { action: L('send this outside the Space', '把它发送到 Space 之外'), target: 'external recipient', reason: L('You asked me to send something out. Anything that leaves the Space needs your approval first.', '你要我把内容发出去。凡是离开 Space 的内容，都需要先经过你的批准。'), effects: PUBLISH_EFFECTS, risk: 'risky', state: 'pending' } })
      const v = await decision<{ ok: boolean }>(rid, apid)
      if (!v.ok) reply = L('Understood, I did not send anything. The draft stays with me.', '明白，我没有发送任何内容，草稿还留在我这里。')
      else {
        const sid = uid('t')
        await toolRow(rid, gid, { id: sid, kind: 'web', name: 'send_message', target: 'external recipient', status: 'ok', ms: 0, title: 'Sent' }, async () => wait(rid, 700))
        reply = L('Sent. ' + tx(reply).en, '已发送。' + tx(reply).zh)
      }
    }
    const aid = uid('a')
    push({ id: aid, kind: 'assistant', at: now(), streaming: true, text: '' })
    await streamText(rid, aid, reply)
    patchItem<'assistant'>(rid, aid, { streaming: false })
    store.insert('messages', { id: store.nextId('cm'), createdAt: now(), updatedAt: now(), revision: 1, channelId, authorId: agentId, body: reply, at: now(), runId: rid }, 'message', L('Agent replied', '智能体已回复'))
  })
}

/** Channel runs that have no stored message yet (running now or waiting for an approval). */
export function openRuns(channelId: Id): { id: Id; conv: Conv }[] {
  const posted = new Set(store.state.c.messages.filter((m) => m.channelId === channelId && m.runId).map((m) => m.runId))
  return Object.entries(convCore.convs).filter(([id, c]) => c.extra.flow?.kind === 'channel-run' && c.extra.flow.params['channel'] === channelId && !c.extra.flow.params['message'] && !posted.has(id)).map(([id, conv]) => ({ id, conv }))
}
