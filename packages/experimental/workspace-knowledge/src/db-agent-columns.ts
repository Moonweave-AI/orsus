/**
 * Columns for the values an agent writes into a database. A database shows only the columns it defines, so a value
 * without a column would be stored and never seen.
 * @module @moonweaveai/orsus-experimental-workspace-knowledge/db-agent-columns
 */
import type { WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import type { DbCellValue, DbPropertyRecord, DbRowRecord } from './schema.ts'

/** Row fields that are stored on the row itself and shown by the column with the same id. */
const FIELD_COLUMNS: readonly DbPropertyRecord[] = [
  { id: 'status', name: 'Status', type: 'select', show: true },
  { id: 'owner', name: 'Owner', type: 'person', show: true },
  { id: 'date', name: 'Target', type: 'date', show: true },
  { id: 'area', name: 'Area', type: 'multi', show: true },
  { id: 'risk', name: 'Risk', type: 'select', show: true },
]

/** What an agent sends for one row. */
export interface AgentRowInput {
  readonly status?: unknown
  readonly owner?: unknown
  readonly date?: unknown
  readonly area?: unknown
  readonly risk?: unknown
  readonly values?: Readonly<Record<string, DbCellValue | null>> | undefined
}

/** The column a key names, by id first and then by name. */
const findColumn = (columns: readonly DbPropertyRecord[], key: string): DbPropertyRecord | undefined => {
  const name = key.trim().toLowerCase()
  return columns.find(col => col.id === key) ?? columns.find(col => col.name.trim().toLowerCase() === name)
}

/** Whether an agent, or a tool in a member's Session, performs the action. */
const writtenByAgent = (actor: WorkspaceActor): boolean =>
  actor.kind === 'agent' || actor.agentAuthored === true || actor.forMember !== undefined

/**
 * Fit the rows an agent writes to the columns of a database: a value may name its column by id or by name, and a field
 * or value without a column gets one. Rows a person writes stay as they are; the interface sends only what it shows.
 * @param actor - who performs the action.
 * @param stored - the columns and rows the database has now. A deleted column leaves its values in the rows, so a new
 * column never takes an id those values use.
 * @param rows - the fields and values of each row.
 * @returns the columns to add, and the values of each row keyed by column id.
 */
export function fitAgentRows<V extends DbCellValue | null>(
  actor: WorkspaceActor,
  stored: { readonly schema: readonly DbPropertyRecord[]; readonly rows: readonly Pick<DbRowRecord, 'values'>[] },
  rows: readonly (Omit<AgentRowInput, 'values'> & { readonly values?: Readonly<Record<string, V>> | undefined })[],
): { readonly added: readonly DbPropertyRecord[]; readonly values: readonly (Record<string, V> | undefined)[] } {
  if (!writtenByAgent(actor)) return { added: [], values: rows.map(row => row.values === undefined ? undefined : { ...row.values }) }
  const columns = [...stored.schema]
  const usedIds = new Set(stored.rows.flatMap(row => Object.keys(row.values ?? {})))
  const add = (column: DbPropertyRecord): void => { columns.push(column) }
  const columnFor = (key: string, value: V): string => {
    const known = findColumn(columns, key)
    if (known !== undefined) return known.id
    let number = columns.length + 1
    while (columns.some(col => col.id === `p-${number}`) || usedIds.has(`p-${number}`)) number += 1
    const type = typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'checkbox' : Array.isArray(value) ? 'multi' : 'text'
    add({ id: `p-${number}`, name: key.trim() || `p-${number}`, type, show: true })
    return `p-${number}`
  }
  const values = rows.map((row) => {
    for (const column of FIELD_COLUMNS) {
      const sent = row[column.id as 'status' | 'owner' | 'date' | 'area' | 'risk']
      if (sent !== undefined && !columns.some(col => col.id === column.id)) add(column)
    }
    return row.values === undefined
      ? undefined
      : Object.fromEntries(Object.entries(row.values).map(([key, value]) => [
        // Clearing a value never adds a column.
        value === null ? findColumn(columns, key)?.id ?? key : columnFor(key, value), value,
      ]))
  })
  return { added: columns.slice(stored.schema.length), values }
}
