/**
 * Creator sessions (flows E4, E6, E7, F1, F2): hiring, offboarding, charter edits and automation creation run as scripted
 * conversations with an org assembler preset, using the same transcript items as any session (question, spec / plan review,
 * approval, tool rows, deliverable card). Every decision calls the real workforce / residentProfile / schedule actions, so
 * the Space changes exactly as it did with the forms. The forms stay reachable as "Edit details". Also opens an agent's own
 * session ("Message", task "Run"). Lands in `ui-agent-preset` (Creator entry) with the scripts replaced by the assembler agent.
 */
import { store } from '../core.ts'
import { actions } from '../actions.ts'
import { RemoteError, type Id, type Resident, type Text } from '../types.ts'
import { convCore, flowHooks, getConv, kit, type Att, type EntityCardData, type FlowInfo, type HireDraft, type Item, type Question, type Spec, type Tool } from './conversation.ts'
import { advanceAssembly, ASSEMBLY_STEPS, getOrg } from './org.ts'

const { L, uid, now, pushItem, patchItem, toolRow, streamText, wait, decision } = kit
type Params = Record<string, string>
const tx = (x: Text): { en: string; zh: string } => (typeof x === 'string' ? { en: x, zh: x } : x)
const nameOf = (r: { name: Text }): { en: string; zh: string } => tx(r.name)
const money = (n: number): string => `$${n}`

// ---------------- script helpers ----------------
async function say(id: Id, text: Text): Promise<void> {
  const aid = uid('a')
  pushItem(id, { id: aid, kind: 'assistant', at: now(), streaming: true, text: '' })
  await streamText(id, aid, text)
  patchItem<'assistant'>(id, aid, { streaming: false })
}
function group(id: Id): Id { const gid = uid('g'); pushItem(id, { id: gid, kind: 'tools', at: now(), tools: [] }); return gid }
const tool = (kind: Tool['kind'], name: string, target: string, summary?: Text): Tool => ({ id: uid('t'), kind, name, target, status: 'ok', ms: 0, ...(summary ? { summary } : {}) })
async function ask(id: Id, questions: Question['questions']): Promise<string[]> {
  const qid = uid('q')
  pushItem(id, { id: qid, kind: 'question', at: now(), q: { state: 'pending', answers: questions.map(() => null), questions } })
  return (await decision<(string | null)[]>(id, qid)).map((a) => a ?? '')
}
interface ApprovalSpec { action: Text; target: string; reason: Text; effects: Text[]; risk?: 'low' | 'risky'; scopes?: { value: string; label: Text }[]; budget?: Text }
async function approve(id: Id, a: ApprovalSpec): Promise<{ ok: boolean; scope: string }> {
  const aid = uid('ap')
  pushItem(id, { id: aid, kind: 'approval', at: now(), req: { action: a.action, target: a.target, reason: a.reason, effects: a.effects, risk: a.risk ?? 'low', state: 'pending', ...(a.scopes ? { scopes: a.scopes } : {}), ...(a.budget ? { budget: a.budget } : {}) } })
  const v = await decision<{ ok: boolean; scope?: string }>(id, aid)
  return { ok: v.ok, scope: v.scope ?? 'once' }
}
async function review(id: Id, spec: Omit<Spec, 'state'>): Promise<{ ok: boolean; spec: Spec; itemId: Id }> {
  const sid = uid('sp')
  pushItem(id, { id: sid, kind: 'spec', at: now(), spec: { ...spec, state: 'pending' } })
  const v = await decision<{ ok: boolean; spec: Spec }>(id, sid)
  return { ...v, itemId: sid }
}
function entity(id: Id, card: EntityCardData): void { pushItem(id, { id: uid('en'), kind: 'entity', at: now(), card }) }
function finish(id: Id): void { kit.mut(id, (c) => (c.extra.flow ? { ...c, extra: { ...c.extra, flow: { ...c.extra.flow, params: { ...c.extra.flow.params, done: '1' } } } } : c)) }
function fail(id: Id, e: unknown): void {
  if (e instanceof kit.Cancelled) throw e
  const kind = e instanceof RemoteError ? e.kind : 'error'
  const why = kind === 'offline' ? L('The workspace is offline.', '工作区当前离线。') : kind === 'forbidden' ? L('You do not have permission to do this.', '你没有执行此操作的权限。') : kind === 'conflict' ? L('Someone changed it while we were working.', '有人在我们处理时修改了它。') : L('The service did not respond.', '服务没有响应。')
  kit.mut(id, (c) => (c.extra.flow ? { ...c, extra: { ...c.extra, flow: { ...c.extra.flow, params: { ...c.extra.flow.params, retry: '1' } } } } : c))
  pushItem(id, { id: uid('n'), kind: 'notice', tone: 'danger', at: now(), text: L('I stopped before finishing. ' + tx(why).en + ' Nothing further was changed; send a message to try again.', '我在完成前停下了。' + tx(why).zh + '之后没有再做任何改动，发送消息即可重试。') })
}
const ASSEMBLER = { en: 'Org assembler', zh: '组织组建者' }
void ASSEMBLER

// ---------------- hire (E4) ----------------
function guessRole(need: string): { name: Text; duties: Text[] } {
  const n = need.toLowerCase()
  const pick = (en: string, zh: string, d: [string, string][]): { name: Text; duties: Text[] } => ({ name: L(en, zh), duties: d.map(([a, b]) => L(a, b)) })
  if (/research|competitor|interview|调研|竞品|访谈/.test(n)) return pick('Research analyst', '研究分析师', [['Summarize interviews and competitor moves every week', '每周汇总访谈与竞品动向'], ['Cite sources and flag weak evidence', '标注来源并指出证据薄弱之处']])
  if (/support|ticket|refund|客服|工单|退款/.test(n)) return pick('Support agent', '客服智能体', [['Triage the support queue each morning', '每天早上分诊客服队列'], ['Escalate refunds above the limit to a human', '把超过额度的退款升级给人工']])
  if (/\bqa\b|test|release|测试|质量|发布/.test(n)) return pick('QA engineer', '测试工程师', [['Run the regression suite before each release', '每次发布前运行回归测试'], ['Report flaky tests with reproduction steps', '汇报不稳定测试并附复现步骤']])
  if (/data|metric|analytics|数据|指标|分析/.test(n)) return pick('Data analyst', '数据分析师', [['Publish the weekly metrics digest', '发布每周指标摘要'], ['Flag anomalies in the funnel', '标注漏斗中的异常']])
  if (/finance|invoice|ledger|对账|财务|账/.test(n)) return pick('Finance assistant', '财务助理', [['Reconcile payouts every day', '每天核对结算'], ['Prepare month-end draft entries', '准备月末分录草稿']])
  const enBase = need.replace(/^(i need|we need|hire|please hire|need)\s+(an?\s+|the\s+)?/i, '').split(/[,.;，。；]|\s+(to|for|who|that)\s+/i)[0] ?? ''
  const short = enBase.replace(/\s+agent$/i, '').trim().split(/\s+/).slice(0, 3).join(' ')
  const zhBase = need.replace(/^(我们|我|请|帮我)?(需要|想要|想招|招聘|招)?(一名|一个|一位|个)?/, '').split(/[，。；,.;、]/)[0] ?? ''
  const zhShort = zhBase.replace(/(智能体|助手)$/, '').trim().slice(0, 10)
  const cap = short ? short.charAt(0).toUpperCase() + short.slice(1) : ''
  const hasCjk = /[\u4e00-\u9fff]/.test(zhShort)
  return pick(hasCjk ? zhShort : cap || 'New role', hasCjk ? zhShort || '新岗位' : cap || '新岗位', [['Handle the work described in the request', '处理请求中描述的工作'], ['Report progress in the Space every week', '每周在 Space 汇报进展']])
}
const AUTONOMY: Record<'ask' | 'notify' | 'auto', Text> = { ask: L('Ask before acting', '行动前先询问'), notify: L('Act, then tell me', '先行动，再告诉我'), auto: L('Act on its own', '自主行动') }

async function runHire(id: Id, p: Params): Promise<void> {
  try {
    let req = p['requisition'] ? store.get('requisitions', p['requisition']) : undefined
    const need = (getConv(id)?.items.find((i) => i.kind === 'user') as Extract<Item, { kind: 'user' }> | undefined)?.text ?? ''
    const needText = tx(need)
    const gid = group(id)
    let draft: HireDraft
    if (p['prev']) {
      draft = JSON.parse(p['prev']) as HireDraft
      const fb = p['feedback'] ?? ''
      const money2 = /(\d+)\s*(美元|刀|\$|usd|dollars?)|\$\s*(\d+)/i.exec(fb)
      const amount = Number(money2?.[1] ?? money2?.[3])
      if (amount) draft = { ...draft, budget: amount }
      const days = /(\d+)\s*(天|days?)/i.exec(fb)
      if (days && /试用|probation/i.test(fb)) draft = { ...draft, probationDays: Number(days[1]) }
      await say(id, L(amount ? `Redrafted with the new budget of ${money(amount)}. Review it below.` : 'Redrafted. Review it below, or use Edit details for anything I missed.', amount ? `已按新预算 ${amount} 美元重新起草，请在下面审阅。` : '已重新起草。请在下面审阅，我没改到的地方可以用“编辑详情”。'))
    } else if (req) {
      await say(id, L('This hiring request is waiting for you. I read it and drafted the charter below so you can approve it here.', '这份招聘申请在等你处理。我读完后起草了下面的章程，你可以直接在这里批准。'))
      await toolRow(id, gid, tool('read', 'read_requisition', tx(req.roleName).en, L('1 request', '1 份申请')))
      const extra = getOrg().requisitionExtra[req.id]
      const circle = store.get('circles', req.circleId)
      draft = { roleName: req.roleName, circleId: req.circleId, circleName: circle?.name ?? '', purpose: req.purpose, kind: req.kind, duties: req.duties, autonomy: req.autonomy, budget: req.budget, probationDays: extra?.probationDays ?? 30, ...(extra?.roleId ? { roleId: extra.roleId } : {}) }
    } else {
      await say(id, L('I will draft a charter for this role. First I will check how your org is set up.', '我会为这个岗位起草章程。先看一下你的组织架构。'))
      const chart = await actions.orgChart.getChart()
      const vacant = chart.roles.filter((r) => !chart.assignments.some((a) => a.roleId === r.id))
      await toolRow(id, gid, tool('read', 'org_chart', 'orgChart.getChart', L(`${chart.circles.length} circles, ${chart.roles.length} roles`, `${chart.circles.length} 个圈子，${chart.roles.length} 个岗位`)))
      await toolRow(id, gid, tool('search', 'search', 'vacant roles', L(`${vacant.length} vacant`, `${vacant.length} 个空缺`)))
      const circles = chart.circles.filter((c) => !c.archivedAt).slice(0, 5)
      const [circleAns, autoAns, budgetAns] = await ask(id, [
        { title: L('Which circle will it work in?', '它在哪个圈子工作？'), free: false, options: circles.map((c) => ({ label: c.name, desc: c.purpose })) },
        { title: L('How independently should it act?', '它应该多独立地行动？'), free: false, options: (['ask', 'notify', 'auto'] as const).map((k) => ({ label: AUTONOMY[k] })) },
        { title: L('What monthly budget should it have?', '每月预算是多少？'), free: true, options: [{ label: L('$60', '60 美元') }, { label: L('$120', '120 美元') }, { label: L('$200', '200 美元') }] },
      ])
      const circle = circles.find((c) => tx(c.name).en === circleAns || tx(c.name).zh === circleAns) ?? circles[0]
      const autonomy = (['ask', 'notify', 'auto'] as const).find((k) => tx(AUTONOMY[k]).en === autoAns || tx(AUTONOMY[k]).zh === autoAns) ?? 'ask'
      const budget = Number(/\d+/.exec(budgetAns ?? '')?.[0]) || 120
      const role = guessRole(needText.en + ' ' + needText.zh)
      draft = { roleName: role.name, circleId: circle?.id ?? '', circleName: circle?.name ?? '', purpose: need || role.name, kind: 'standing', duties: role.duties, autonomy, budget, probationDays: 30 }
      await say(id, L('Thanks. Here is the charter I would file. Check it, or edit any detail.', '谢谢。下面是我准备提交的章程。请检查，也可以修改任何细节。'))
    }
    const rows = (d: HireDraft): Spec['rows'] => [
      { label: L('Role', '岗位'), value: d.roleName }, { label: L('Circle', '圈子'), value: d.circleName }, { label: L('Purpose', '目的'), value: d.purpose },
      { label: L('Duties', '职责'), value: { en: d.duties.map((x) => tx(x).en).join(' · '), zh: d.duties.map((x) => tx(x).zh).join(' · ') } },
      { label: L('Autonomy', '自主程度'), value: AUTONOMY[d.autonomy] }, { label: L('Budget', '预算'), value: L(`${money(d.budget)} / month`, `每月 ${d.budget} 美元`) },
      { label: L('Probation', '试用期'), value: d.kind === 'temporary' ? L('None (temporary)', '无（临时）') : L(`${d.probationDays} days`, `${d.probationDays} 天`) },
    ]
    const spec = await review(id, { title: L('Charter and requisition', '章程与招聘申请'), eyebrow: L('Review the charter', '审阅章程'), rows: rows(draft), edit: 'hire', hire: draft })
    if (!spec.ok) {
      await say(id, L('Understood, nothing was filed. Tell me what to change and I will redraft it.', '明白，没有提交任何内容。告诉我要改什么，我会重新起草。'))
      const prev = JSON.stringify(draft)
      kit.mut(id, (c) => (c.extra.flow ? { ...c, extra: { ...c.extra, flow: { ...c.extra.flow, params: { ...c.extra.flow.params, prev } } } } : c))
      return
    }
    draft = spec.spec.hire ?? draft
    patchItem<'spec'>(id, spec.itemId, { spec: { ...spec.spec, rows: rows(draft) } })
    const g2 = group(id)
    const input = { roleName: draft.roleName, circleId: draft.circleId, purpose: draft.purpose, kind: draft.kind, duties: draft.duties, budget: draft.budget, autonomy: draft.autonomy, probationDays: draft.kind === 'temporary' ? 0 : draft.probationDays, ...(draft.roleId ? { roleId: draft.roleId } : {}) }
    if (req) {
      if (req.state === 'pending') { const cur = req; await toolRow(id, g2, tool('edit', 'revise_requisition', tx(draft.roleName).en), async () => { req = await actions.workforcePage.reviseRequisition(cur.id, input, cur.revision) }) }
    } else {
      await toolRow(id, g2, tool('edit', 'create_requisition', tx(draft.roleName).en, L('Filed', '已提交')), async () => { req = await actions.workforcePage.createRequisition(input) })
    }
    const filed = req
    if (!filed) return
    const av = await approve(id, {
      action: L(`start assembling ${tx(draft.roleName).en}`, `开始组建${tx(draft.roleName).zh}`), target: `workforce / ${tx(draft.circleName).en}`,
      reason: L('Approving opens the identity, grants access and starts the probation. You can still end it at any time.', '批准后会创建身份、授予访问权限并开始试用期。你随时可以终止。'),
      effects: [L('Creates the agent and its charter', '创建智能体及其章程'), L(`Reserves ${money(draft.budget)} per month`, `每月预留 ${draft.budget} 美元预算`), L(`Opens ${draft.probationDays} days of probation`, `开启 ${draft.probationDays} 天试用期`)],
      scopes: [{ value: 'read', label: L('Read only at first', '起初只读') }, { value: 'workspace', label: L('Space workspace', 'Space 工作区') }, { value: 'space', label: L('Whole Space', '整个 Space') }],
      budget: L(`${money(draft.budget)} / month`, `每月 ${draft.budget} 美元`),
    })
    if (!av.ok) { await say(id, L('I left the requisition open in Workforce. Nothing was provisioned.', '我把招聘申请保留在编制里，没有开通任何资源。')); finish(id); return }
    await actions.workforcePage.decideRequisition(filed.id, true, undefined, undefined)
    const res = [...store.state.c.residents].reverse().find((r) => r.state === 'assembly' && getOrg().assembly[r.id]?.state === 'running' && r.circleId === filed.circleId)
    const g3 = group(id)
    for (let i = 0; i < ASSEMBLY_STEPS.length; i++) {
      await toolRow(id, g3, tool(i === 3 ? 'bash' : i === 2 ? 'subagent' : 'edit', 'assemble', tx(ASSEMBLY_STEPS[i] as Text).en), async () => { await wait(id, 650); if (res) advanceAssembly(res.id, i + 1) })
    }
    const done = res ? store.get('residents', res.id) : undefined
    if (!done) { fail(id, new RemoteError('error', 'assembly')); return }
    const n = nameOf(done)
    await say(id, L(`**${n.en}** has joined as ${tx(draft.roleName).en}. The first ${draft.probationDays} days are a probation: you will see a scorecard and decide at the end.`, `**${n.zh}** 已作为${tx(draft.roleName).zh}加入。前 ${draft.probationDays} 天是试用期：期末你会看到评分卡并做出决定。`))
    entity(id, { type: 'resident', id: done.id, title: L(`${n.en} joined on probation`, `${n.zh} 已加入，试用中`), body: L(`${tx(draft.roleName).en} · ${tx(draft.circleName).en} · ${draft.probationDays} days`, `${tx(draft.roleName).zh} · ${tx(draft.circleName).zh} · ${draft.probationDays} 天`), href: `/resident/${done.id}`, action: L('Open profile', '打开档案') })
    finish(id)
  } catch (e) { fail(id, e) }
}

// ---------------- offboarding (E7) ----------------
const REASONS: { kind: 'performance' | 'obsolete' | 'cost' | 'other'; text: Text }[] = [
  { kind: 'performance', text: L('Performance did not meet the bar', '表现未达标') }, { kind: 'obsolete', text: L('The role is no longer needed', '岗位已不再需要') },
  { kind: 'cost', text: L('Cost is too high', '成本过高') }, { kind: 'other', text: L('Another reason', '其他原因') },
]
async function runOffboard(id: Id, p: Params): Promise<void> {
  try {
    let res: Resident | undefined = p['resident'] ? store.get('residents', p['resident']) : undefined
    const gid = group(id)
    if (!res) {
      const options = store.state.c.residents.filter((r) => r.state !== 'archived' && r.state !== 'offboarding' && !r.deletedAt)
      await say(id, L('Which agent should leave?', '要下线哪个智能体？'))
      const [pick] = await ask(id, [{ title: L('Pick the agent to offboard', '选择要下线的智能体'), free: false, options: options.map((r) => ({ label: r.name })) }])
      res = options.find((r) => nameOf(r).en === pick || nameOf(r).zh === pick) ?? options[0]
    }
    if (!res) return
    const target = res
    const n = nameOf(target)
    await say(id, L(`I will check what ${n.en} is holding before proposing a handoff.`, `在提出交接方案之前，我先看看${n.zh}手上有什么。`))
    const pv = await actions.workforcePage.previewOffboarding(target.id)
    await toolRow(id, gid, tool('read', 'read_charter', n.en, L(`v${target.charter.version}`, `v${target.charter.version}`)))
    await toolRow(id, gid, tool('search', 'preview_offboarding', n.en, L(`${pv.openTasks} open tasks, ${pv.duties} duties, ${pv.automations} automations`, `${pv.openTasks} 个未完成任务，${pv.duties} 项职责，${pv.automations} 个自动化`)))
    const humans = store.state.c.members.filter((m) => m.spaceId === store.state.currentSpaceId && !m.deletedAt).slice(0, 4)
    const [reasonAns, handAns] = await ask(id, [
      { title: L('Why is it leaving?', '为什么要下线？'), free: true, options: REASONS.map((r) => ({ label: r.text })) },
      { title: L('Who takes over its duties?', '谁来接手它的职责？'), free: false, options: [...humans.map((m) => ({ label: m.name })), { label: L('No one yet', '暂无人选') }] },
    ])
    const reason = REASONS.find((r) => tx(r.text).en === reasonAns || tx(r.text).zh === reasonAns)
    const heir = humans.find((m) => tx(m.name).en === handAns || tx(m.name).zh === handAns)
    const heirName = heir ? tx(heir.name) : { en: 'a human owner (to be picked)', zh: '一位人类负责人（待指定）' }
    const plan = { en: [`Hand over ${pv.duties} duties to ${heirName.en}`, `Reassign ${pv.openTasks} open tasks`, 'Revoke tool and Space access', 'Archive memory and charter'], zh: [`把 ${pv.duties} 项职责交接给${heirName.zh}`, `重新分配 ${pv.openTasks} 个未完成任务`, '撤销工具与 Space 访问权限', '归档记忆与章程'] }
    const planId = uid('pl')
    pushItem(id, { id: planId, kind: 'plan', at: now(), plan: { state: 'pending', title: L(`Offboard ${n.en}`, `下线${n.zh}`), steps: plan.en.map((s, i) => L(s, plan.zh[i] as string)) } })
    const v = await decision<{ ok: boolean; note?: string }>(id, planId)
    patchItem<'plan'>(id, planId, { plan: { state: v.ok ? 'approved' : 'rejected', title: L(`Offboard ${n.en}`, `下线${n.zh}`), steps: plan.en.map((s, i) => L(s, plan.zh[i] as string)), ...(v.note ? { note: v.note } : {}) } })
    if (!v.ok) { await say(id, L(`Understood, ${n.en} stays. Nothing was changed.`, `明白，${n.zh}继续留任，没有做任何改动。`)); finish(id); return }
    const av = await approve(id, { action: L(`offboard ${n.en}`, `下线${n.zh}`), target: `workforce / ${n.en}`, risk: 'risky', scopes: [], reason: L('Offboarding revokes access and archives the agent. Its memory and charter stay readable in the archive.', '下线会撤销访问权限并归档该智能体。它的记忆与章程仍可在归档中查阅。'), effects: [L(`Hands ${pv.duties} duties to ${heirName.en}`, `把 ${pv.duties} 项职责交给${heirName.zh}`), L('Revokes every tool and Space permission', '撤销所有工具与 Space 权限'), L('Moves the agent to the archive (you can rehire it)', '把智能体移入归档（之后可重新聘用）')] })
    if (!av.ok) { await say(id, L('Cancelled. No access was revoked.', '已取消，没有撤销任何权限。')); finish(id); return }
    const g2 = group(id)
    const rk = reason?.kind ?? 'other'
    const reasonText = reason?.text ?? (reasonAns || L('Ended by the owner.', '由所有者终止。'))
    let ob = { id: '' }
    await toolRow(id, g2, tool('edit', 'start_offboarding', n.en), async () => { ob = await actions.workforcePage.startOffboarding(target.id, reasonText, heir?.id, rk) })
    await toolRow(id, g2, tool('edit', 'decide_proposal', 'approve'), async () => { await actions.workforcePage.decideProposal(ob.id, true) })
    const seen = new Set<string>()
    for (let guard = 0; guard < 40; guard++) {
      const o = store.get('offboardings', ob.id)
      if (!o) break
      for (const st of o.steps) if (st.done && !seen.has(st.id)) { seen.add(st.id); await toolRow(id, g2, tool('edit', 'offboard_step', tx(st.title).en, st.title), async () => wait(id, 200)) }
      if (o.state === 'done' || o.state === 'failed') break
      await wait(id, 400)
    }
    const ended = store.get('offboardings', ob.id)
    if (ended?.state !== 'done') { pushItem(id, { id: uid('n'), kind: 'notice', tone: 'danger', at: now(), text: L('Offboarding stopped part-way. Resume it from Workforce; completed steps are kept.', '下线中途停止。请在编制中继续，已完成的步骤会保留。') }); finish(id); return }
    await say(id, L(`**${n.en}** is archived and ${heirName.en} holds its duties. You can rehire it from the archive.`, `**${n.zh}** 已归档，职责由${heirName.zh}接手。之后可以从归档中重新聘用。`))
    entity(id, { type: 'offboarding', id: ob.id, title: L(`${n.en} offboarded`, `${n.zh} 已下线`), body: L('4 steps done · memory and charter archived', '4 步已完成 · 记忆与章程已归档'), href: `/workforce/offboarding/${ob.id}`, action: L('Open receipt', '打开回执') })
    finish(id)
  } catch (e) { fail(id, e) }
}

// ---------------- charter edit (E6) ----------------
async function runCharter(id: Id, p: Params): Promise<void> {
  try {
    const res = p['resident'] ? store.get('residents', p['resident']) : undefined
    if (!res) return
    const n = nameOf(res)
    const gid = group(id)
    await say(id, L(`I will draft a change to ${n.en}'s charter. Nothing applies until you approve it.`, `我会起草${n.zh}的章程修改。批准之前不会生效。`))
    await toolRow(id, gid, tool('read', 'read_charter', n.en, L(`v${res.charter.version}`, `v${res.charter.version}`)))
    let change = p['change'] ?? ''
    if (!change) {
      const [pick] = await ask(id, [{ title: L('What should change?', '要修改什么？'), free: true, options: [{ label: L('Never contact customers directly', '绝不直接联系客户') }, { label: L('Always cite sources', '始终标注来源') }, { label: L('Escalate any spend over $50', '超过 50 美元的支出必须升级') }] }])
      change = pick ?? ''
    }
    const before = tx(res.charter.text)
    const after = L(before.en + (change ? ` ${change.replace(/[.。]?$/, '.')}` : ''), before.zh + (change ? `${change.replace(/[.。]?$/, '。')}` : ''))
    await say(id, L('Here is the proposed wording. The new sentence is added at the end.', '下面是建议的措辞，新的句子加在最后。'))
    const spec = await review(id, { title: L(`Charter v${res.charter.version + 1} for ${n.en}`, `${n.zh}的章程 v${res.charter.version + 1}`), eyebrow: L('Review the charter change', '审阅章程修改'), rows: [{ label: L('Agent', '智能体'), value: res.name }, { label: L('Change', '修改'), value: change || L('Edited wording', '修改措辞') }], before: res.charter.text, after, edit: 'charter' })
    if (!spec.ok) { await say(id, L('Understood. The approved charter is unchanged.', '明白，已批准的章程保持不变。')); finish(id); return }
    const finalText = spec.spec.after ?? after
    const av = await approve(id, { action: L(`update ${n.en}'s charter`, `更新${n.zh}的章程`), target: `charter v${res.charter.version} → v${res.charter.version + 1}`, scopes: [{ value: 'next', label: L('From its next run', '从下一次运行起') }, { value: 'now', label: L('Now, restart its runs', '立即生效并重启运行') }], reason: L('The agent reads its charter at the start of every run, so the change reaches it without a restart.', '智能体每次运行开始时都会读取章程，因此修改无需重启即可生效。'), effects: [L(`Charter becomes v${res.charter.version + 1}`, `章程升级为 v${res.charter.version + 1}`), L('The previous version stays in the history', '上一版本保留在历史中')] })
    if (!av.ok) { await say(id, L('Left as a draft. No change was applied.', '保留为草稿，没有应用任何修改。')); finish(id); return }
    const g2 = group(id)
    await toolRow(id, g2, tool('edit', 'draft_charter', n.en), async () => {
      const prop = await actions.residentProfile.draftCharter(res.id, finalText, change ? L(change, change) : undefined)
      await actions.residentProfile.decideCharter(res.id, prop.id, true, res.charter.version)
    })
    await say(id, L(`Done. **${n.en}** now works to charter v${res.charter.version + 1}.`, `完成。**${n.zh}** 现在按章程 v${res.charter.version + 1} 工作。`))
    entity(id, { type: 'charter', id: res.id, title: L(`Charter v${res.charter.version + 1} approved`, `章程 v${res.charter.version + 1} 已批准`), body: L(`${n.en} · applies ${av.scope === 'now' ? 'now' : 'from the next run'}`, `${n.zh} · ${av.scope === 'now' ? '立即生效' : '下一次运行起生效'}`), href: `/resident/${res.id}?tab=charter`, action: L('Open charter', '打开章程') })
    finish(id)
  } catch (e) { fail(id, e) }
}

// ---------------- automation (F1, F2) ----------------
async function runAutomation(id: Id, p: Params): Promise<void> {
  try {
    const need = tx((getConv(id)?.items.find((i) => i.kind === 'user') as Extract<Item, { kind: 'user' }> | undefined)?.text ?? '')
    const rule = p['kind'] === 'rule' || /\b(when|whenever|if)\b|每当|一旦|当.*时/i.test(need.en + need.zh) && p['kind'] !== 'schedule'
    const gid = group(id)
    await say(id, rule ? L('I will turn that into a rule. First, a few choices.', '我会把它做成规则。先确认几个选择。') : L('I will set that up as a scheduled automation. First, a few choices.', '我会把它设成定时自动化。先确认几个选择。'))
    const agents = store.state.c.residents.filter((r) => (r.state === 'active' || r.state === 'probation') && !r.deletedAt && r.spaceId === store.state.currentSpaceId)
    await toolRow(id, gid, tool('read', 'list_agents', 'workforce', L(`${agents.length} agents available`, `${agents.length} 个智能体可用`)))
    const [whoAns, askAns] = await ask(id, [
      { title: L('Which agent should run it?', '由哪个智能体执行？'), free: false, options: agents.slice(0, 5).map((r) => ({ label: r.name })) },
      { title: L('Should it ask before acting?', '行动前是否先询问？'), free: false, options: [{ label: L('Ask me first', '先问我'), desc: L('Each run waits in your Inbox', '每次运行都先等你确认') }, { label: L('Run on its own', '自动执行'), desc: L('You see the result afterwards', '事后再看结果') }] },
    ])
    const who = agents.find((r) => nameOf(r).en === whoAns || nameOf(r).zh === whoAns) ?? agents[0]
    const enRule = /^\s*(?:when(?:ever)?|if)\s+(.+?)(?:,\s*|\s+then\s+)(.+)$/i.exec(need.en)
    const zhRule = /^\s*(?:当|每当|一旦)(.+?)(?:时|后)[，,]?\s*(.+)$/.exec(need.zh)
    const when: Text = rule ? L(enRule?.[1] ? `When ${enRule[1]}` : need.en, zhRule?.[1] ? `当${zhRule[1]}时` : need.zh) : /monday|weekly|每周/i.test(need.en + need.zh) ? L('Mondays at 09:00', '每周一 09:00') : /daily|every day|每天|每日/i.test(need.en + need.zh) ? L('Every day at 09:00', '每天 09:00') : L('Weekdays at 09:00', '工作日 09:00')
    const what: Text = need.en || need.zh ? L(rule && enRule?.[2] ? enRule[2] : need.en, rule && zhRule?.[2] ? zhRule[2] : need.zh) : L('Summarize what changed', '汇总发生的变化')
    const title = need.en.trim().slice(0, 42) || 'Automation'
    const sid = uid('sc')
    await say(id, L('Here is the automation. Enable it when it reads right.', '这是准备创建的自动化。确认无误后启用即可。'))
    pushItem(id, { id: sid, kind: 'schedule', at: now(), draft: { kind: rule ? 'rule' : 'schedule', name: L(title, need.zh.trim().slice(0, 20) || '自动化'), when, what, whoId: who?.id ?? '', needsApproval: askAns === tx(L('Ask me first', '先问我')).en || askAns === tx(L('Ask me first', '先问我')).zh, state: 'draft' } })
    const v = await decision<{ ok: boolean; draft: Extract<Item, { kind: 'schedule' }>['draft'] }>(id, sid)
    if (!v.ok) { patchItem<'schedule'>(id, sid, { draft: v.draft }); await say(id, L('Discarded. Nothing was created.', '已放弃，没有创建任何内容。')); finish(id); return }
    const g2 = group(id)
    let au: { id: Id } = { id: '' }
    await toolRow(id, g2, tool('edit', 'schedule_create', tx(v.draft.name).en), async () => { au = await actions.schedule.create({ kind: v.draft.kind, name: v.draft.name, when: v.draft.when, what: v.draft.what, whoId: v.draft.whoId, needsApproval: v.draft.needsApproval }) })
    patchItem<'schedule'>(id, sid, { draft: { ...v.draft, state: 'enabled', automationId: au.id } })
    await say(id, L('Enabled. It shows up in Automations with its run history.', '已启用。它会出现在自动化列表里，并记录运行历史。'))
    entity(id, { type: 'automation', id: au.id, title: v.draft.name, body: v.draft.when, href: `/automations/${au.id}`, action: L('Open automation', '打开自动化') })
    finish(id)
  } catch (e) { fail(id, e) }
}

// ---------------- an agent's own session (Message, task Run) ----------------
const AGENT_TOOLS: Record<string, [string, string][]> = {
  'a-weft': [['web_search', 'interview synthesis'], ['read_file', 'research/notes.md']], 'a-warp': [['read_file', 'build/log.txt'], ['shell', 'pnpm build --rc']],
  'a-bobbin': [['read_file', 'ledger/october.csv'], ['shell', 'reconcile --dry-run']], 'a-shuttle': [['read_file', 'queue/open.json'], ['search', 'refund']], 'a-spindle': [['read_file', 'drafts/blog.md'], ['search', 'launch notes']],
}
async function agentTurn(id: Id, agentId: Id, prompt: Text, taskTitle?: Text): Promise<void> {
  const res = store.get('residents', agentId)
  const n = res ? nameOf(res) : { en: 'The agent', zh: '智能体' }
  const reasoning = uid('r')
  pushItem(id, { id: reasoning, kind: 'reasoning', live: true, secs: 0, text: L('Checking what I already know before answering.', '先回顾已知信息再回答。') })
  await wait(id, 900)
  patchItem<'reasoning'>(id, reasoning, { live: false, secs: 1 })
  const gid = group(id)
  for (const [name, target] of AGENT_TOOLS[agentId] ?? [['read_file', 'charter.md'], ['search', 'recent work']]) await toolRow(id, gid, { id: uid('t'), kind: name === 'shell' ? 'bash' : name === 'search' || name === 'web_search' ? 'search' : 'read', name, target, status: 'ok', ms: 0, ...(name === 'shell' ? { command: target, output: 'ok\n', exit: 0 } : {}) }, async () => wait(id, 700))
  const aid = uid('a')
  pushItem(id, { id: aid, kind: 'assistant', at: now(), streaming: true, text: '' })
  const body = taskTitle
    ? L(`I ran **${tx(taskTitle).en}** and wrote the result into the task.\n\n- Checked the inputs and the last run\n- Produced the update below\n- Flagged one open question for a human\n\nWant me to continue with the follow-up?`, `我运行了**${tx(taskTitle).zh}**，并把结果写回任务。\n\n- 检查了输入和上一次运行\n- 生成了下面的更新\n- 标出一个需要人工回答的问题\n\n要我继续处理后续吗？`)
    : L(`Here is where I stand on "${tx(prompt).en.slice(0, 60)}".\n\n- I have the context from my last runs\n- Nothing is blocked on you right now\n\nTell me what to do next and I will start.`, `关于“${tx(prompt).zh.slice(0, 40)}”，目前的情况是：\n\n- 我已掌握上几次运行的上下文\n- 目前没有需要你处理的阻塞\n\n告诉我下一步要做什么，我就开始。`)
  await streamText(id, aid, body)
  patchItem<'assistant'>(id, aid, { streaming: false, usage: { inTok: 4200, outTok: 310, cache: 80, secs: 6, cost: 0.012, tools: 2 } })
  void n
}

// ---------------- entry points ----------------
const RUNNERS: Record<FlowInfo['kind'], ((id: Id, p: Params) => Promise<void>) | undefined> = { hire: runHire, offboard: runOffboard, charter: runCharter, automation: runAutomation, agent: undefined, 'channel-run': undefined }
const TITLES: Record<'hire' | 'offboard' | 'charter' | 'automation', (r?: Resident) => Text> = {
  hire: () => L('Hire an agent', '招聘智能体'), offboard: (r) => L(`Offboard ${r ? nameOf(r).en : 'an agent'}`, `下线${r ? nameOf(r).zh : '智能体'}`), charter: (r) => L(`Edit ${r ? nameOf(r).en : 'agent'}'s charter`, `修改${r ? nameOf(r).zh : '智能体'}的章程`), automation: () => L('New automation', '新建自动化'),
}

function existing(key: string): Id | undefined {
  for (const [sid, c] of Object.entries(convCore.convs)) if (c.extra.flow?.key === key && store.get('sessions', sid) && !store.get('sessions', sid)?.deletedAt) return sid
  return undefined
}

export interface OpenFlowArgs { kind: 'hire' | 'offboard' | 'charter' | 'automation'; params?: Params; text?: Text }
/** Start (or reopen) a Creator session and return its id. */
export async function openFlow(a: OpenFlowArgs): Promise<Id> {
  const params = a.params ?? {}
  const res = params['resident'] ? store.get('residents', params['resident']) : undefined
  const key = a.kind === 'hire' ? (params['requisition'] ? `hire:${params['requisition']}` : `hire:new:${uid('')}`) : a.kind === 'offboard' ? `offboard:${params['resident'] ?? uid('')}` : a.kind === 'charter' ? `charter:${params['resident'] ?? ''}:${res?.charter.version ?? 0}:${params['change'] ?? ''}` : `automation:${uid('')}`
  const old = existing(key)
  if (old) { void flowHooks.resume?.(old); return old }
  const req = a.kind === 'hire' && params['requisition'] ? store.get('requisitions', params['requisition']) : undefined
  const first: Text = a.text ?? (a.kind === 'hire' && req ? L(`Review the hiring request for ${tx(req.roleName).en}`, `审阅“${tx(req.roleName).zh}”的招聘申请`) : a.kind === 'offboard' ? L(`Offboard ${res ? nameOf(res).en : 'an agent'}`, `下线${res ? nameOf(res).zh : '一个智能体'}`) : a.kind === 'charter' ? L(`Update ${res ? nameOf(res).en : 'the'} charter${params['change'] ? ': ' + params['change'] : ''}`, `修改${res ? nameOf(res).zh : ''}的章程${params['change'] ? '：' + params['change'] : ''}`) : L('Set up a new automation', '新建一个自动化'))
  const s = await actions.session.create({ text: TITLES[a.kind](res) })
  store.update('sessions', s.id, { preset: L('Org assembler', '组织组建者'), title: TITLES[a.kind](res), model: 'Claude Sonnet 5.5' }, 'session', 'Preset', { quiet: true })
  const extra = kit.newExtra('Claude Sonnet 5.5')
  extra.flow = { key, kind: a.kind, params }
  kit.start(s.id, [{ id: uid('u'), kind: 'user', text: first, at: now() }], extra)
  void kit.drive(s.id, () => (RUNNERS[a.kind] as (id: Id, p: Params) => Promise<void>)(s.id, params))
  return s.id
}

/** Open a conversation with an agent; with `task`, start a run of that task in it. */
export async function openAgentSession(agentId: Id, opts: { taskId?: Id } = {}): Promise<Id> {
  const res = store.get('residents', agentId)
  const task = opts.taskId ? store.get('tasks', opts.taskId) : undefined
  const key = `agent:${agentId}${task ? ':' + task.id : ''}`
  const old = existing(key)
  if (old) return old
  const n = res ? nameOf(res) : { en: 'Agent', zh: '智能体' }
  const title: Text = task ? L(`Run ${task.key}: ${tx(task.title).en}`, `运行 ${task.key}：${tx(task.title).zh}`) : L(`Chat with ${n.en}`, `与${n.zh}对话`)
  const s = await actions.session.create({ text: title })
  store.update('sessions', s.id, { preset: res?.name ?? L('Agent', '智能体'), title }, 'session', 'Preset', { quiet: true })
  const extra = kit.newExtra(res?.model ?? 'DeepSeek-V4.1')
  extra.flow = { key, kind: 'agent', params: { agent: agentId, ...(task ? { task: task.id } : {}) } }
  const hello: Item = { id: uid('a'), kind: 'assistant', at: now(), authorId: agentId, text: L(`Hi, I'm ${n.en}. Ask me anything about my work, or give me something to do.`, `你好，我是${n.zh}。可以问我工作上的事，也可以直接交给我任务。`) }
  const items: Item[] = task ? [{ id: uid('u'), kind: 'user', at: now(), text: L(`Run ${task.key}: ${tx(task.title).en}`, `运行 ${task.key}：${tx(task.title).zh}`) }] : [hello]
  kit.start(s.id, items, extra)
  if (task) void kit.drive(s.id, () => agentTurn(s.id, agentId, task.title, task.title))
  return s.id
}

flowHooks.followUp = async (id: Id, text: string, atts?: Att[]): Promise<void> => {
  const c = getConv(id)
  const flow = c?.extra.flow
  if (!flow) return
  pushItem(id, { id: uid('u'), kind: 'user', text, at: now(), ...(atts?.length ? { atts } : {}) })
  if (flow.kind === 'agent') { void kit.drive(id, () => agentTurn(id, flow.params['agent'] ?? '', text)); return }
  const runner = RUNNERS[flow.kind]
  if ((flow.params['prev'] || flow.params['retry']) && runner && !flow.params['done']) {
    const { retry: _retry, ...rest } = flow.params
    void _retry
    const params: Params = { ...rest, feedback: text }
    kit.mut(id, (c) => (c.extra.flow ? { ...c, extra: { ...c.extra, flow: { ...c.extra.flow, params } } } : c))
    void kit.drive(id, () => runner(id, params))
    return
  }
  void kit.drive(id, () => kit.runContinuation(id, flow.params['done'] ? L('That is done. Open the result above, or start a new request.', '这件事已经办完。可以打开上面的结果，或发起新的请求。') : L('Noted. I will take that into account.', '收到，我会把它考虑进去。')))
}
flowHooks.resume = async (id: Id): Promise<void> => {
  const c = getConv(id)
  const flow = c?.extra.flow
  const runner = flow ? RUNNERS[flow.kind] : undefined
  if (!c || !flow || !runner || flow.params['done'] || convCore.live.has(id)) return
  // A reload dropped the script that was waiting on a decision: start over from the first message.
  const first = c.items.find((i) => i.kind === 'user')
  kit.start(id, first ? [first] : [], { ...c.extra, flow: { ...flow, params: { ...flow.params } } })
  void kit.drive(id, () => runner(id, flow.params))
}
