/**
 * Deterministic organization tree: workspace, leads and teams in rows, the cards of each team stacked under it.
 * Parents stand centred above their children; a thin line runs down the left side of every stack.
 * @module @moonweaveai/orsus-experimental-client-ui-people/client/graph-layout
 */

import type { PersonEntity, RoleEntity, TeamEntity } from './types.ts'

/** Node kinds of the organization tree. */
export type GraphKind = 'root' | 'team' | 'role' | 'person' | 'agent' | 'fold'

/** Widest column of the tree, in CSS pixels. */
export const GRAPH_CARD_WIDTH = 200
/** Narrowest column of the tree, in CSS pixels. */
export const GRAPH_CARD_MIN_WIDTH = 156
/** Height of a workspace, lead, or team card, in CSS pixels. */
export const GRAPH_CARD_HEIGHT = 56
/** Height of a stacked card, in CSS pixels. */
export const GRAPH_STACK_HEIGHT = 48
/** Most cards a stack shows before it folds. */
export const GRAPH_FOLD_LIMIT = 6
/** Space between two columns, in CSS pixels. */
export const GRAPH_COLUMN_GAP = 16
const ROW_GAP = 32
const STACK_GAP = 8
const INDENT = 14
/** Group key of the people without a role. */
const LOOSE = 'loose'

/** One positioned card of the organization tree. `x` and `y` denote the top-left corner. */
export interface GraphNode {
  readonly id: string
  readonly kind: GraphKind
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  /** Row of the card, counted from the workspace; used for keyboard steps. */
  readonly tier: number
  /** True for a card in the stack under a team. */
  readonly stacked?: boolean | undefined
  readonly label: string
  readonly subtitle?: string | undefined
  /** Person shown by the card's face. */
  readonly personId?: string | undefined
  readonly vacant?: boolean | undefined
  readonly hue?: number | undefined
  /** Team id of a team or stacked card; `loose` for the people without a role. */
  readonly team?: string | undefined
  /** Peek id the card opens; empty for the workspace, the unassigned column and fold toggles. */
  readonly open: string
  /** Fold group key toggled when `kind === 'fold'`. */
  readonly foldKey?: string | undefined
}

/** One SVG line between two cards. */
export interface GraphEdge {
  readonly id: string
  readonly from: string
  readonly to: string
  readonly path: string
  /** Team color of a stack line. */
  readonly hue?: number | undefined
}

/** Complete deterministic layout of the organization tree. */
export interface Graph {
  readonly nodes: readonly GraphNode[]
  readonly edges: readonly GraphEdge[]
  readonly width: number
  readonly height: number
}

/** Options controlling peek targets, column width, fold state, and localized captions. */
export interface BuildGraphOptions {
  readonly rolePeekPrefix?: string | undefined
  readonly teamPeekPrefix?: string | undefined
  readonly cardWidth?: number | undefined
  /** Most cards per stack; a longer stack shows one less and a `+N` card. */
  readonly foldLimit?: number | undefined
  /** Stacks the person has unfolded. */
  readonly expandedFolds?: ReadonlySet<string> | undefined
  readonly formatMore: (count: number) => string
  readonly formatTeamCount: (count: number) => string
  readonly formatRoleCount: (count: number) => string
  readonly formatMemberCount: (count: number) => string
  /** Caption of a fold card. */
  readonly foldHint: string
  /** Caption of a role nobody holds. */
  readonly vacantLabel: string
  /** Title of the column of people without a role. */
  readonly unassignedLabel: string
  /** Caption of a person who has neither a role nor a title. */
  readonly noRoleLabel: string
}

/**
 * The cards and lines to light up when one card is picked: its team and that team's lead.
 * @param pickedId - id of the picked card.
 * @param graph - the laid out tree.
 * @returns ids of cards and lines, or null when the card belongs to no team.
 */
export function teamHighlight(pickedId: string, graph: Graph): ReadonlySet<string> | null {
  const picked = graph.nodes.find(node => node.id === pickedId)
  if (picked === undefined) return null
  const teams = new Set(picked.team === undefined
    ? graph.edges.filter(edge => edge.from === pickedId && picked.kind !== 'root')
      .flatMap(edge => graph.nodes.find(node => node.id === edge.to)?.team ?? [])
    : [picked.team])
  if (teams.size === 0) return null
  const lit = new Set<string>(graph.nodes.filter(node => node.team !== undefined && teams.has(node.team)).map(node => node.id))
  // Walk up from the team cards to the lead and the workspace.
  for (const edge of graph.edges) {
    if (lit.has(edge.to) && !lit.has(edge.from)) lit.add(edge.from)
  }
  for (const edge of graph.edges) if (lit.has(edge.from) && lit.has(edge.to)) lit.add(edge.id)
  return lit
}

type Card = Omit<GraphNode, 'x' | 'y' | 'w' | 'h' | 'tier' | 'stacked'>

/** A card of the upper rows with the stack that hangs under it. */
interface Branch {
  readonly card: Card
  readonly children: Branch[]
  readonly stack: readonly Card[]
}

/**
 * Build and place the organization tree.
 * @param workspace - label of the workspace card.
 * @param people - active members and agents.
 * @param roles - roles across teams.
 * @param teams - organization teams.
 * @param options - peek prefixes, column width, fold state, and captions.
 * @returns positioned cards, SVG edges, and total bounding box dimensions.
 */
export function buildGraph(
  workspace: string,
  people: readonly PersonEntity[],
  roles: readonly RoleEntity[],
  teams: readonly TeamEntity[],
  options: BuildGraphOptions,
): Graph {
  const {
    rolePeekPrefix = 'role:',
    teamPeekPrefix = 'team:',
    cardWidth = GRAPH_CARD_WIDTH,
    foldLimit = GRAPH_FOLD_LIMIT,
    expandedFolds = new Set<string>(),
  } = options
  const find = (id: string | undefined): PersonEntity | undefined => people.find(item => item.id === id)
  const face = (item: PersonEntity): Pick<Card, 'kind' | 'personId' | 'open'> => (
    { kind: item.kind === 'agent' ? 'agent' : 'person', personId: item.id, open: item.id }
  )
  const folded = (cards: readonly Card[], foldKey: string, team: string, hue: number | undefined): readonly Card[] => {
    if (cards.length <= foldLimit || expandedFolds.has(foldKey)) return cards
    const shown = cards.slice(0, Math.max(0, foldLimit - 1))
    return [...shown, {
      id: `fold:${foldKey}`, kind: 'fold', label: options.formatMore(cards.length - shown.length),
      subtitle: options.foldHint, team, hue, open: '', foldKey,
    }]
  }

  const teamBranches = teams.map((team, index): Branch => {
    const hue = index % 6
    const own = roles.filter(role => role.team === team.id)
    const owner = find(team.owner)
    const cards = own.map((role): Card => {
      const holder = find(role.holder)
      const id = `r:${role.id}`
      if (holder !== undefined) return { id, ...face(holder), label: holder.name, subtitle: role.name, team: team.id, hue }
      return {
        id, kind: 'role', label: role.name, subtitle: options.vacantLabel, vacant: true, team: team.id, hue,
        open: `${rolePeekPrefix}${role.id}`,
      }
    })
    return {
      card: {
        id: `t:${team.id}`, kind: 'team', label: team.name, hue, team: team.id, open: `${teamPeekPrefix}${team.id}`,
        subtitle: [options.formatRoleCount(own.length), ...(owner === undefined ? [] : [owner.name])].join(' · '),
      },
      children: [],
      stack: folded(cards, `team:${team.id}`, team.id, hue),
    }
  })

  // Leads who hold no role stand between the workspace and the teams they lead.
  const holders = new Set(roles.flatMap(role => role.holder === undefined ? [] : [role.holder]))
  const leads = new Map<string, Branch>()
  const top: Branch[] = []
  teams.forEach((team, index) => {
    const branch = teamBranches[index]
    if (branch === undefined) return
    const owner = find(team.owner)
    if (owner === undefined || holders.has(owner.id)) { top.push(branch); return }
    let lead = leads.get(owner.id)
    if (lead === undefined) {
      lead = { card: { id: `m:${owner.id}`, ...face(owner), label: owner.name, subtitle: owner.title }, children: [], stack: [] }
      leads.set(owner.id, lead)
      top.push(lead)
    }
    lead.children.push(branch)
  })

  const loose = people.filter(item => !holders.has(item.id) && !leads.has(item.id) && item.roleId === undefined)
  if (loose.length > 0) {
    const cards = loose.map((item): Card => (
      { id: `m:${item.id}`, ...face(item), label: item.name, subtitle: item.title ?? options.noRoleLabel, team: LOOSE }
    ))
    top.push({
      card: {
        id: LOOSE, kind: 'team', label: options.unassignedLabel, subtitle: options.formatMemberCount(loose.length),
        team: LOOSE, open: '',
      },
      children: [],
      stack: folded(cards, LOOSE, LOOSE, undefined),
    })
  }

  const root: Branch = {
    card: { id: 'ws', kind: 'root', label: workspace, subtitle: options.formatTeamCount(teams.length), open: '' },
    children: top,
    stack: [],
  }
  return placeTree(root, cardWidth, leads.size > 0 ? 2 : 1)
}

/** Place the rows of leads and teams and hang every stack under its team. All teams share one row. */
function placeTree(root: Branch, width: number, teamTier: number): Graph {
  const nodes: GraphNode[] = []
  const edges: GraphEdge[] = []
  const rowY = (tier: number): number => tier * (GRAPH_CARD_HEIGHT + ROW_GAP)
  let next = 0
  const place = (branch: Branch, tier: number): GraphNode => {
    const at = branch.card.team === undefined ? tier : teamTier
    const under = branch.children.map(child => place(child, at + 1))
    const first = under[0]
    const last = under[under.length - 1]
    let x = next
    if (first === undefined || last === undefined) next += width + GRAPH_COLUMN_GAP
    else x = (first.x + last.x) / 2
    const node: GraphNode = { ...branch.card, x, y: rowY(at), w: width, h: GRAPH_CARD_HEIGHT, tier: at }
    nodes.push(node)
    const x1 = x + width / 2
    const y1 = node.y + node.h
    for (const child of under) {
      const x2 = child.x + width / 2
      edges.push({
        id: `${node.id}->${child.id}`, from: node.id, to: child.id,
        path: `M${x1} ${y1} C${x1} ${y1 + ROW_GAP / 2} ${x2} ${y1 + ROW_GAP / 2} ${x2} ${y1 + ROW_GAP} V${child.y}`,
      })
    }
    branch.stack.forEach((card, index) => {
      const y = y1 + STACK_GAP + index * (GRAPH_STACK_HEIGHT + STACK_GAP)
      nodes.push({ ...card, x: x + INDENT, y, w: width - INDENT, h: GRAPH_STACK_HEIGHT, tier: at + 1 + index, stacked: true })
      edges.push({
        id: `${node.id}->${card.id}`, from: node.id, to: card.id, hue: card.hue,
        path: `M${x + INDENT / 2} ${y1} V${y + GRAPH_STACK_HEIGHT / 2} H${x + INDENT}`,
      })
    })
    return node
  }
  place(root, 0)
  return {
    nodes: nodes.toSorted((a, b) => a.tier - b.tier || a.x - b.x),
    edges,
    width: Math.max(0, next - GRAPH_COLUMN_GAP),
    height: Math.max(0, ...nodes.map(node => node.y + node.h)),
  }
}
