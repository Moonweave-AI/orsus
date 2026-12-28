/**
 * Pure client data derivation for Home from `workspaceStore` and `sessions.list`.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/home/workspace-data
 */

import { CATEGORY_HUES, categoryHueOf, localDayOf, type CategoryHue, type kit, toolDisplayName, formatUiPrimitiveText } from '@moonweaveai/orsus-client-ui-primitives'
import type { InboxEntity, PersonEntity } from '../inbox/kinds.ts'
import type { HomeFields } from './entity.ts'
import type { HomeTranslate } from './model.ts'
import type { HomeRecent } from './recents.ts'
import type {
  DayEventBar, DayRunBar, HomeAgentSummary, HomeGoalSummary, HomeLiveSnapshot,
  HomePickupCard, HomeProjectCard, HomeRunState, HomeWorkspaceSlices, WorkingAgentRow,
} from './workspace-types.ts'

export * from './workspace-types.ts'

const DAY_MS = 86_400_000
const HARNESS_PROMPT_RE = /^\[orsus:harness=([a-z0-9][a-z0-9_-]{0,47})\]/iu

function readPersonHarnessId(rec: Readonly<Record<string, unknown>>): string | undefined {
  const direct = typeof rec['harnessId'] === 'string' ? rec['harnessId'].trim().toLowerCase() : ''
  if (direct !== '' && direct !== 'orsus') return direct
  const prompt = typeof rec['prompt'] === 'string' ? rec['prompt'] : ''
  const matched = HARNESS_PROMPT_RE.exec(prompt)?.[1]?.toLowerCase() ?? ''
  return matched !== '' && matched !== 'orsus' ? matched : undefined
}

function primitiveLocaleHint(locale: string | undefined, fallback: string): string {
  if (locale === undefined) return fallback
  return locale.toLowerCase().startsWith('zh') ? '中文' : 'en'
}
const VALID_HUES: ReadonlySet<string> = new Set(CATEGORY_HUES)
const asString = (v: unknown): string | undefined => typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined
const asNumber = (v: unknown): number | undefined => typeof v === 'number' && Number.isFinite(v) ? v : undefined
const resolveHue = (raw: unknown, id: string): CategoryHue =>
  typeof raw === 'string' && VALID_HUES.has(raw) ? raw as CategoryHue : categoryHueOf(id)
const shortDate = (ms: number, locale: string | undefined): string =>
  new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(ms)

/** A stored calendar day number names a UTC date, so it is formatted in UTC. */
const shortDay = (day: number, locale: string | undefined): string =>
  new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(day * DAY_MS)

/**
 * Read the recorded state of a run or of its calendar block.
 * @param status - stored status.
 * @returns the state Home shows; an unknown or absent status counts as planned.
 */
function runStateOf(status: string | undefined): HomeRunState {
  return status === 'running' || status === 'done' || status === 'stopped' ? status : 'planned'
}

function classifyProjectIcon(name: string): HomeProjectCard['iconKind'] {
  const lower = name.toLowerCase()
  if (/(?:launch|ship|release|v\d)/u.test(lower)) return 'rocket'
  if (/(?:finance|billing|budget|book|invoice|revenue)/u.test(lower)) return 'finance'
  if (/(?:customer|onboard|team|hire|people|user)/u.test(lower)) return 'users'
  return 'folder'
}

/**
 * Format elapsed working duration for `'Working now'` rows.
 * @param t - Home translator.
 * @param startedAt - epoch milliseconds when work started.
 * @param now - current reading timestamp.
 * @returns localized short elapsed text.
 */
export function elapsedWorkText(t: HomeTranslate, startedAt: number | undefined, now: number): string {
  if (startedAt === undefined || now <= 0 || startedAt > now) return ''
  const minutes = Math.floor((now - startedAt) / 60_000)
  if (minutes < 1) return t('working.elapsedNow')
  if (minutes < 60) return t('working.elapsedMin', { count: minutes })
  return t('working.elapsedHr', { count: Math.floor(minutes / 60) })
}

/**
 * Derive the complete live view model for Home from `HomeFields`, `workspaceStore` slices, and tracked recents.
 * @param home - member `home` entity when ready.
 * @param slices - live client slices from `workspaceStore` and `sessions.list`.
 * @param recents - browser-persisted recently opened page routes for this member.
 * @param locale - active BCP 47 locale tag.
 * @param t - Home translator for localized meta strings.
 * @param busy - agents the shared agent state reports as working; only they are listed as working.
 * @param live - running Sessions of the shared live state, which name what an agent without a stored run does.
 * @returns derived snapshot for Home sections.
 */
export function deriveHomeLiveSnapshot(
  home: HomeFields | undefined, slices: HomeWorkspaceSlices, recents: readonly HomeRecent[], locale: string | undefined, t: HomeTranslate,
  busy: readonly string[],
  live: readonly kit.LiveSession[] = [],
): HomeLiveSnapshot {
  const now = home?.now && home.now > 0 ? home.now : Date.now()
  const localeHint = primitiveLocaleHint(locale, t('panel'))
  const goneAgentLabel = formatUiPrimitiveText('gone.agent', undefined, localeHint)
  const todayDay = localDayOf(now)
  const dayStart = new Date(now)
  dayStart.setHours(0, 0, 0, 0)
  const dayStartMs = dayStart.getTime()

  const peopleById = new Map<string, PersonEntity>(slices.people.map(p => [p.id, p]))
  const inboxById = new Map<string, InboxEntity>(slices.inbox.map(i => [i.id, i]))
  const projectNames = new Map<string, string>((home?.choices.projects ?? []).map(p => [p.id, p.title]))
  for (const proj of slices.projects) {
    const id = asString(proj['id']), name = asString(proj['name'])
    if (id !== undefined && name !== undefined) projectNames.set(id, name)
  }

  const agentMap = new Map<string, HomeAgentSummary>()
  for (const person of slices.people) {
    if (person.kind !== 'agent' || person.status !== 'active') continue
    const rec: Readonly<Record<string, unknown>> = { ...person }
    const role = asString(rec['title']) ?? asString(rec['about'])
    const avatar = asString(rec['avatar'])
    const harnessId = readPersonHarnessId(rec)
    agentMap.set(person.id, {
      id: person.id, name: person.name,
      ...(role === undefined ? {} : { role }),
      ...(avatar === undefined ? {} : { avatar }),
      ...(harnessId === undefined ? {} : { harnessId }),
    })
  }
  for (const choice of home?.choices.agents ?? []) {
    const prev = agentMap.get(choice.id)
    const role = prev?.role ?? choice.role
    agentMap.set(choice.id, {
      id: choice.id, name: prev?.name ?? choice.name,
      ...(role === undefined ? {} : { role }),
      ...(prev?.avatar === undefined ? {} : { avatar: prev.avatar }),
      ...(prev?.harnessId === undefined ? {} : { harnessId: prev.harnessId }),
    })
  }

  const sessionsById = new Map(slices.sessions.map(s => [s.id, s]))
  const workingMap = new Map<string, WorkingAgentRow>()
  const setWorking = (row: WorkingAgentRow): void => { if (!workingMap.has(row.id)) workingMap.set(row.id, row) }

  for (const group of slices.groups) {
    const groupId = asString(group['id']), groupName = asString(group['name'])
    const live = group['liveActivities']
    if (!Array.isArray(live)) continue
    for (const entry of live) {
      if (entry === null || typeof entry !== 'object') continue
      const rec = entry as Record<string, unknown>
      const agentId = asString(rec['agentId'])
      if (agentId === undefined) continue
      const meta = agentMap.get(agentId)
      const name = meta?.name ?? asString(rec['agentName']) ?? goneAgentLabel
      const tool = asString(rec['currentToolLabel'])
      const what = asString(rec['stepTitle']) ?? (tool === undefined ? meta?.role ?? name : toolDisplayName(tool))
      setWorking({
        id: agentId, name, avatar: meta?.avatar, ...(meta?.harnessId === undefined ? {} : { harnessId: meta.harnessId }),
        what, ...(groupName === undefined ? {} : { where: `#${groupName}` }),
        startedAt: asNumber(rec['startedAt']),
        ...(groupId === undefined ? {} : { channelId: groupId }),
      })
    }
  }
  for (const run of slices.runs) {
    if (run['status'] !== 'running') continue
    const agentId = asString(run['agent']), title = asString(run['title'])
    if (agentId === undefined || title === undefined) continue
    const meta = agentMap.get(agentId), sessionId = asString(run['session']), projId = asString(run['project'])
    const where = (projId === undefined ? undefined : projectNames.get(projId)) ?? asString(run['sessionTitle']) ?? asString(run['task'])
    const what = (sessionId === undefined ? undefined : sessionsById.get(sessionId)?.stepHint) ?? title
    setWorking({
      id: agentId, name: meta?.name ?? goneAgentLabel, avatar: meta?.avatar,
      ...(meta?.harnessId === undefined ? {} : { harnessId: meta.harnessId }),
      what, ...(where === undefined ? {} : { where }),
      startedAt: asNumber(run['startedAt']),
      ...(sessionId === undefined ? {} : { sessionId }),
    })
  }
  // An Agent that answers in its own Session has neither a run nor a background task.
  for (const row of slices.workSessions) {
    const agentId = asString(row['agent']), sessionId = asString(row['sessionId']) ?? asString(row['id'])
    const meta = agentId === undefined ? undefined : agentMap.get(agentId)
    const sess = sessionId === undefined ? undefined : sessionsById.get(sessionId)
    if (meta === undefined || sess?.running !== true) continue
    const what = [sess.stepHint, sess.displayTitle, meta.role].find(text => text !== undefined && text !== '') ?? meta.name
    setWorking({
      id: meta.id, name: meta.name, avatar: meta.avatar,
      ...(meta.harnessId === undefined ? {} : { harnessId: meta.harnessId }),
      what, startedAt: sess.updatedAt, sessionId: sess.id,
    })
  }

  // The shared agent state decides who is working; the records above only say on what.
  for (const id of busy) {
    const meta = agentMap.get(id)
    if (meta === undefined) continue
    const session = live.find(entry => entry.agentId === id)
    const doing = session?.task?.title
      ?? (session?.tool === undefined ? session?.text : toolDisplayName(session.tool))
    setWorking({
      id, name: meta.name, avatar: meta.avatar,
      ...(meta.harnessId === undefined ? {} : { harnessId: meta.harnessId }),
      what: doing ?? meta.role ?? meta.name,
      ...(session === undefined ? {} : { startedAt: session.since, sessionId: session.sessionId }),
    })
  }
  const busyIds = new Set(busy)
  const workingAgents = [...workingMap.values()].filter(row => busyIds.has(row.id))
  const waiting = new Set(slices.inbox.flatMap(item => item.status === 'open' && item.kind !== 'info' && item.kind !== 'mention' ? [item.agent] : []))
  const freeAgents = [...agentMap.values()].filter(agent => !busyIds.has(agent.id) && !waiting.has(agent.id))

  const events: DayEventBar[] = []
  const runs: DayRunBar[] = []
  const seenRunKeys = new Set<string>()
  const weekday = new Date(todayDay * DAY_MS).getUTCDay()
  const rawTodayBlocks = slices.blocks.filter((b) => {
    const day = asNumber(b['day'])
    if (day === undefined || day > todayDay || b['state'] === 'canceled') return false
    const standsToday = day === todayDay
      || (b['repeat'] === 'weekly' && (todayDay - day) % 7 === 0)
      || (b['repeat'] === 'weekdays' && weekday >= 1 && weekday <= 5)
    // A run block that names this block as its plan already shows today's occurrence.
    return standsToday && !slices.blocks.some(run => run['plan'] === b['id'] && run['day'] === todayDay)
  })

  if (rawTodayBlocks.length > 0) {
    for (const block of rawTodayBlocks) {
      const id = asString(block['id'])
      const title = asString(block['title'])
      const fromHour = asNumber(block['from'])
      const toHour = asNumber(block['to'])
      if (id === undefined || title === undefined || fromHour === undefined || toHour === undefined || toHour <= fromHour) continue
      const whoId = asString(block['who'])
      const person = whoId === undefined ? undefined : peopleById.get(whoId)
      if (block['kind'] === 'run' || person?.kind === 'agent' || (whoId !== undefined && agentMap.has(whoId))) {
        const dedupeKey = asString(block['run']) ?? asString(block['task']) ?? title.toLowerCase()
        if (seenRunKeys.has(dedupeKey)) continue
        seenRunKeys.add(dedupeKey)
        const agent = whoId === undefined ? undefined : agentMap.get(whoId)
        const state = asString(block['state'])
        runs.push({
          id, title: title.replace(/^[A-Za-z]+\s+run:\s*/u, ''), agentId: whoId ?? 'agent',
          agentName: agent?.name ?? person?.name ?? goneAgentLabel, agentAvatar: agent?.avatar,
          fromHour, toHour, state: runStateOf(state), sessionId: asString(block['session']),
        })
      } else {
        const hue: CategoryHue = asString(block['kind']) === 'focus' ? 'sky' : /1:1|sync/iu.test(title) ? 'amber' : 'teal'
        const endClock = `${String(Math.floor(toHour)).padStart(2, '0')}:${String(Math.round((toHour % 1) * 60)).padStart(2, '0')}`
        const ownerLabel = person?.self === true || whoId === undefined ? t('capture.me') : person?.name
        const subtitle = toHour - fromHour >= 1.25 && ownerLabel !== undefined ? `${ownerLabel} · ${endClock}` : undefined
        events.push({ id, title, subtitle, fromHour, toHour, hue })
      }
    }
  } else {
    for (const row of home?.today ?? []) {
      if (row.type !== 'block' || row.startsAt === undefined || row.endsAt === undefined) continue
      const fromHour = (row.startsAt - dayStartMs) / 3_600_000
      const toHour = Math.max(fromHour + 0.5, (row.endsAt - dayStartMs) / 3_600_000)
      if (row.who?.kind === 'agent') {
        runs.push({
          id: row.id, title: row.title, agentId: row.who.id, agentName: row.who.name || goneAgentLabel,
          agentAvatar: agentMap.get(row.who.id)?.avatar,
          fromHour, toHour, state: row.done ? 'done' : row.running ? 'running' : 'planned',
        })
      } else {
        events.push({ id: row.id, title: row.title, fromHour, toHour, hue: /focus/iu.test(row.title) ? 'sky' : 'teal' })
      }
    }
  }
  for (const run of slices.runs) {
    const id = asString(run['id'])
    const title = asString(run['title'])
    const agentId = asString(run['agent'])
    const startedAt = asNumber(run['startedAt'])
    const status = asString(run['status'])
    if (id === undefined || title === undefined || agentId === undefined || startedAt === undefined) continue
    if (localDayOf(startedAt) !== todayDay && status !== 'running') continue
    const taskKey = asString(run['task'])
    if (seenRunKeys.has(id) || (taskKey !== undefined && seenRunKeys.has(taskKey))) continue
    seenRunKeys.add(id)
    if (taskKey !== undefined) seenRunKeys.add(taskKey)
    const fromHour = Math.max(0, (startedAt - dayStartMs) / 3_600_000)
    const endedAt = run['result'] !== null && typeof run['result'] === 'object'
      ? asNumber((run['result'] as Record<string, unknown>)['endedAt'])
      : undefined
    const toHour = Math.min(24, Math.max(fromHour, ((endedAt ?? (status === 'running' ? now : startedAt)) - dayStartMs) / 3_600_000))
    const agent = agentMap.get(agentId)
    runs.push({
      id, title: title.replace(/^[A-Za-z]+\s+run:\s*/u, ''), agentId,
      agentName: agent?.name ?? goneAgentLabel, agentAvatar: agent?.avatar,
      fromHour, toHour, state: runStateOf(status), sessionId: asString(run['session']),
    })
  }

  const allHours = [...events.flatMap(e => [e.fromHour, e.toHour]), ...runs.flatMap(r => [r.fromHour, r.toHour])]
  const minHour = allHours.length === 0 ? 8 : Math.max(0, Math.min(8, Math.floor(Math.min(...allHours))))
  const maxHour = allHours.length === 0 ? 18 : Math.min(24, Math.max(18, Math.ceil(Math.max(...allHours))))

  const tasksByProject = new Map<string, { total: number; done: number; assignees: Set<string> }>()
  for (const task of slices.tasks) {
    if (task['trashed'] === true || task['archived'] === true || task['status'] === 'canceled') continue
    const projId = asString(task['project'])
    if (projId === undefined) continue
    const entry = tasksByProject.get(projId) ?? { total: 0, done: 0, assignees: new Set<string>() }
    entry.total += 1
    if (task['status'] === 'done') entry.done += 1
    const assignee = asString(task['assignee'])
    if (assignee !== undefined) entry.assignees.add(assignee)
    tasksByProject.set(projId, entry)
  }
  const milestonesByProject = new Map<string, { title: string; at: number }[]>()
  for (const ms of slices.milestones) {
    const projId = asString(ms['project']), title = asString(ms['title']), at = asNumber(ms['at'])
    if (ms['trashed'] === true || projId === undefined || title === undefined || at === undefined) continue
    const list = milestonesByProject.get(projId) ?? []
    list.push({ title, at })
    milestonesByProject.set(projId, list)
  }

  const activeWorkProjects = slices.projects.filter(p => p['status'] === 'active' && asString(p['name']) !== undefined)
  const nonInboxProjects = activeWorkProjects.filter(p => asString(p['name'])?.toLowerCase() !== 'inbox')
  const chosenWorkProjects = (nonInboxProjects.length > 0 ? nonInboxProjects : activeWorkProjects).toSorted((a, b) => {
    const rank = (h: unknown): number => h === 'off' ? 0 : h === 'risk' ? 1 : 2
    return rank(a['health']) - rank(b['health']) || (asNumber(a['due']) ?? 999_999) - (asNumber(b['due']) ?? 999_999)
  })

  const projectCards: HomeProjectCard[] = chosenWorkProjects.length > 0
    ? chosenWorkProjects.slice(0, 3).map((proj) => {
      const id = String(proj['id']), name = String(proj['name']), stats = tasksByProject.get(id)
      const total = asNumber(proj['taskCount']) ?? stats?.total ?? 0, done = asNumber(proj['doneTaskCount']) ?? stats?.done ?? 0
      const dueDay = asNumber(proj['due']), createdAt = asNumber(proj['createdAt'])
      const expected = dueDay !== undefined && createdAt !== undefined && dueDay * DAY_MS > createdAt
        ? Math.min(1, Math.max(0, (now - createdAt) / (dueDay * DAY_MS - createdAt))) : undefined
      const health = proj['health'] === 'off' || proj['health'] === 'risk' || proj['health'] === 'on' ? proj['health'] : undefined
      const lateDays = dueDay !== undefined && dueDay < todayDay ? todayDay - dueDay : 0
      const upcomingMs = (milestonesByProject.get(id) ?? []).filter(m => m.at >= todayDay).toSorted((l, r) => l.at - r.at)[0]
      const nextLabel = upcomingMs !== undefined ? `${upcomingMs.title}, ${shortDay(upcomingMs.at, locale)}`
        : dueDay !== undefined ? t('projects.dueLabel', { date: shortDay(dueDay, locale) }) : undefined
      const memberIds = new Set<string>()
      const lead = asString(proj['lead'])
      if (lead !== undefined) memberIds.add(lead)
      if (Array.isArray(proj['members'])) for (const m of proj['members']) if (typeof m === 'string') memberIds.add(m)
      for (const a of stats?.assignees ?? []) memberIds.add(a)
      const team: kit.AvatarStackPerson[] = [...memberIds].slice(0, 3).flatMap((pid): kit.AvatarStackPerson[] => {
        const p = peopleById.get(pid)
        if (p !== undefined) return [{ id: String(p.id), name: p.name, kind: p.kind }]
        const ag = agentMap.get(pid)
        return ag === undefined ? [] : [{ id: ag.id, name: ag.name, kind: 'agent', avatar: ag.avatar }]
      })
      return {
        id, name, hue: resolveHue(proj['hue'], id), iconKind: classifyProjectIcon(name),
        ...(total > 0 ? { tasks: { done: Math.min(done, total), total } } : {}),
        ...(expected === undefined ? {} : { expected }), ...(health === undefined ? {} : { health }), lateDays,
        ...(nextLabel === undefined ? {} : { nextLabel }), team,
      }
    })
    : (home?.choices.projects ?? []).filter(p => p.title.toLowerCase() !== 'inbox').slice(0, 3).map(p => ({
      id: p.id, name: p.title, hue: categoryHueOf(p.id), iconKind: classifyProjectIcon(p.title),
      lateDays: 0, team: [],
    }))

  const pickupCards: HomePickupCard[] = []
  const seenTitles = new Set<string>()
  const nonBlankSessions = slices.sessions.filter(s => !s.blank && s.origin !== 'subagent').toSorted((a, b) => b.updatedAt - a.updatedAt)

  for (const sess of nonBlankSessions.slice(0, 2)) {
    const title = sess.displayTitle.trim() !== '' ? sess.displayTitle : sess.title ?? t('workSession')
    seenTitles.add(title.toLowerCase())
    const mins = Math.max(1, Math.floor((now - sess.updatedAt) / 60_000))
    const age = mins < 60 ? t('working.elapsedMin', { count: mins }) : shortDate(sess.updatedAt, locale)
    pickupCards.push({
      id: `session:${sess.id}`, kind: 'session', title, meta: `${t('pickup.session')} · ${age}`, hue: 'indigo',
      ...(sess.stepHint === undefined ? {} : { snippet: sess.stepHint }),
      target: { type: 'session', sessionId: sess.id },
    })
  }
  for (const page of recents) {
    // Settings and Home itself are places, not work to go on with.
    if (pickupCards.length >= 6 || /^#\/(settings|home)\b/.test(page.to) || seenTitles.has(page.label.toLowerCase())) continue
    seenTitles.add(page.label.toLowerCase())
    pickupCards.push({
      id: `recent:${page.to}`, kind: 'page', title: page.label, meta: t('pickup.page'),
      hue: categoryHueOf(page.to), target: { type: 'hash', to: page.to },
    })
  }
  const activeDocs = slices.docs.filter(d => d['trashed'] !== true && asString(d['title']) !== undefined)
    .toSorted((a, b) => (asNumber(b['updatedAt']) ?? 0) - (asNumber(a['updatedAt']) ?? 0))
  for (const doc of activeDocs.slice(0, 2)) {
    const id = String(doc['id']), title = String(doc['title'])
    if (pickupCards.length >= 6 || seenTitles.has(title.toLowerCase())) continue
    seenTitles.add(title.toLowerCase())
    const editorId = asString(doc['updatedBy']) ?? asString(doc['createdBy'])
    const editorName = editorId === undefined ? undefined : peopleById.get(editorId)?.name
    const meta = editorName !== undefined ? `${t('pickup.page')} · ${t('pickup.editedBy', { name: editorName })}` : t('pickup.page')
    pickupCards.push({
      id: `doc:${id}`, kind: 'doc', title, meta, hue: 'orange',
      ...(asString(doc['summary']) === undefined ? {} : { snippet: asString(doc['summary']) }), target: { type: 'doc', docId: id },
    })
  }
  const recentFiles = slices.files.filter(file => file['kind'] !== 'folder' && file['trashed'] !== true)
    .toSorted((a, b) => (asNumber(b['mod']) ?? 0) - (asNumber(a['mod']) ?? 0))
  for (const file of recentFiles.slice(0, 2)) {
    const id = asString(file['id']), name = asString(file['name'])
    if (pickupCards.length >= 6 || id === undefined || name === undefined || seenTitles.has(name.toLowerCase())) continue
    seenTitles.add(name.toLowerCase())
    const isSheet = /\.(?:xlsx|xls|csv|tsv|ods)$/iu.test(name)
    pickupCards.push({
      id: `file:${id}`, kind: 'file', title: name, meta: t('pickup.file'),
      hue: isSheet ? 'teal' : 'sky', target: { type: 'file', fileId: id },
    })
  }

  const goals: HomeGoalSummary[] = slices.goals
    .filter(g => g['state'] === 'active' && g['archived'] !== true && g['trashedAt'] === undefined && asString(g['title']) !== undefined)
    .slice(0, 3)
    .map(g => ({
      id: String(g['id']),
      title: String(g['title']),
      progressPct: Math.round(Math.min(1, Math.max(0, asNumber(g['progress']) ?? 0)) * 100),
    }))

  const isFreshWorkspace = home !== undefined && home.needsCount === 0 && home.needs.length === 0
    && home.today.length === 0 && home.later.length === 0 && home.openTitles.length === 0
    && (home.away?.length ?? 0) === 0 && projectCards.length === 0 && activeDocs.length === 0 && nonBlankSessions.length === 0

  return {
    isFreshWorkspace, workingAgents, freeAgents, dayRibbon: { startHour: minHour, endHour: maxHour, events, runs },
    projectCards, pickupCards, goals, inboxById, peopleById,
  }
}
