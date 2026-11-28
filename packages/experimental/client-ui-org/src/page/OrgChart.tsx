/**
 * Organization chart: teams as columns with their roles and holders, unassigned people in their own column.
 * Narrow containers show the same tree as one indented list. An owner whose teams hold agents that need attention
 * carries an escalation strip.
 */

import { useMemo, type KeyboardEvent, type ReactNode } from 'react'
import { Avatar, Button, Tag, type AgentAvatarState } from '@moonweaveai/dsh-client-ui-primitives'
import { SPACE_NODE, type OrgGraph, type OrgGraphNode, type OrgGraphTarget } from './graph-model.ts'
import type { OrgTranslate } from './locales.ts'
import { OrgLegend } from './OrgLegend.tsx'
import { personKey, teamScope, type OrgModel, type OrgPerson } from './model.ts'
import css from './OrgChart.module.css'

/** One node with the nodes below it. */
interface Branch {
  readonly node: OrgGraphNode
  readonly children: readonly Branch[]
}

/**
 * Arrange graph nodes as a tree: Space, teams and sub-teams, roles, then holders; people without a role hang from
 * the Space. A person holding several roles appears under each.
 * @param graph - filtered graph.
 * @returns the branches directly under the Space.
 */
export function buildBranches(graph: OrgGraph): readonly Branch[] {
  const nodes = new Map(graph.nodes.map(node => [node.key, node]))
  const down = new Map<string, string[]>()
  const add = (parent: string, child: string): void => { down.set(parent, [...down.get(parent) ?? [], child]) }
  for (const edge of graph.edges) {
    if (edge.kind === 'HOLDS_ROLE') add(edge.to, edge.from)
    else add(edge.from, edge.to)
  }
  const grow = (key: string): Branch | undefined => {
    const node = nodes.get(key)
    // Roles and holders come before sub-teams.
    const children = (down.get(key) ?? []).flatMap(child => grow(child) ?? [])
    return node === undefined ? undefined
      : { node, children: [...children.filter(child => child.node.kind !== 'team'), ...children.filter(child => child.node.kind === 'team')] }
  }
  return (down.get(SPACE_NODE) ?? []).flatMap(key => grow(key) ?? [])
}

/** Avatar ring of an agent: refused is blocked, paused waits, an unfinished lifecycle step is in progress. */
function agentRing(person: OrgPerson | undefined): Extract<AgentAvatarState, 'idle' | 'waiting' | 'working' | 'blocked'> {
  const agent = person?.agent
  if (agent === undefined) return 'idle'
  if (agent.frozen) return 'blocked'
  if (agent.paused === true) return 'waiting'
  return agent.status === 'active' ? 'idle' : 'working'
}

const needsAttention = (person: OrgPerson): boolean =>
  person.kind === 'agent' && person.agent !== undefined && person.agent.status !== 'archived'
  && (person.agent.frozen || person.agent.paused === true || person.agent.status !== 'active')

/**
 * Draw the chart.
 * @param props - merged organization, filtered graph, and navigation.
 * @returns the legend and the tree, or the empty hint.
 */
export function OrgChart({ model, graph, onOpen, t }: {
  readonly model: OrgModel
  readonly graph: OrgGraph
  readonly onOpen: (target: OrgGraphTarget) => void
  readonly t: OrgTranslate
}): ReactNode {
  const branches = useMemo(() => buildBranches(graph), [graph])
  const people = useMemo(() => new Map(model.people.map(person => [personKey(person.kind, person.id), person])), [model])
  /** Agents needing attention, per human, among those who share one of the human's teams. */
  const escalations = useMemo(() => {
    const flagged = model.people.filter(needsAttention)
    return (human: OrgPerson): readonly OrgPerson[] => {
      const scopes = human.roles.map(role => teamScope(model.teams, role.teamId))
      return flagged.filter(agent => agent.roles.some(role => scopes.some(scope => scope?.has(role.teamId) === true)))
    }
  }, [model])
  if (graph.nodes.length <= 1) return <p className={css.empty}>{t('graph.empty')}</p>
  const key = (node: OrgGraphNode): string => node.key.startsWith('person:') ? node.key.slice('person:'.length) : node.key
  const move = (event: KeyboardEvent<HTMLDivElement>): void => {
    const cards = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-card]')]
    const index = cards.indexOf(document.activeElement as HTMLElement)
    if (index < 0) return
    const target = event.key === 'ArrowDown' ? cards[index + 1]
      : event.key === 'ArrowUp' ? cards[index - 1]
        : event.key === 'Home' ? cards[0]
          : event.key === 'End' ? cards.at(-1)
            : event.key === 'ArrowLeft'
              ? cards.slice(0, index).reverse().find(card => Number(card.dataset['depth']) < Number(cards[index]?.dataset['depth']))
              : event.key === 'ArrowRight'
                ? cards.find((card, at) => at === index + 1 && Number(card.dataset['depth']) > Number(cards[index]?.dataset['depth']))
                : undefined
    if (target === undefined) return
    event.preventDefault()
    target.focus()
  }
  const card = (node: OrgGraphNode, depth: number): ReactNode => {
    const person = node.target?.type === 'agent' || node.target?.type === 'member'
      ? people.get(personKey(node.target.type === 'agent' ? 'agent' : 'human', node.target.id)) : undefined
    const label = t('graph.node', { kind: t(`graph.kind.${node.kind}`), name: node.label })
    const flagged = person?.kind === 'human' ? escalations(person) : []
    const target = node.target
    return <div className={css.cardWrap}>
      <button type="button" className={css.card} data-card data-kind={node.kind} data-depth={depth} aria-label={label}
        onClick={() => { if (target !== undefined) onOpen(target) }}>
        {node.kind === 'agent' || node.kind === 'agentUnassigned'
          ? <Avatar kind="agent" size={28} name={node.label} state={agentRing(person)} stateLabel={t(`ring.${agentRing(person)}`)} />
          : node.kind === 'member' || node.kind === 'memberUnassigned'
            ? <Avatar kind="human" size={28} name={node.label} />
            : <span className={css.mark} data-kind={node.kind} aria-hidden="true" />}
        <span className={css.text}>
          <span className={css.name}>{node.label}</span>
          <span className={css.sub}>{t(`graph.kind.${node.kind}`)}{person?.agent?.model === undefined ? '' : ` · ${person.agent.model}`}</span>
        </span>
        {node.kind === 'vacant' && <Tag tone="warning">{t('roles.vacant')}</Tag>}
      </button>
      {flagged.length > 0 && <div className={css.strip} role="status">
        <span>{t('chart.attention', { count: flagged.length })}</span>
        <Button size="sm" variant="ghost" onClick={() => { onOpen({ type: 'agent', id: (flagged[0] as OrgPerson).id }) }}>
          {t('chart.review')}
        </Button>
      </div>}
    </div>
  }
  const render = (branch: Branch, depth: number): ReactNode => <li key={`${depth}:${key(branch.node)}`} className={css.item}>
    {card(branch.node, depth)}
    {branch.children.length > 0 && <ul className={css.group}>{branch.children.map(child => render(child, depth + 1))}</ul>}
  </li>
  const space = graph.nodes.find(node => node.key === SPACE_NODE)
  return <div className={css.chart}>
    <OrgLegend graph={graph} t={t} />
    <div role="group" aria-label={t('chart.label')} onKeyDown={move}>
      <p className={css.space}>{space?.label}</p>
      <ul className={css.columns}>{branches.map(branch => render(branch, 0))}</ul>
    </div>
    <p className={css.hint}>{t('chart.hint')}</p>
  </div>
}
