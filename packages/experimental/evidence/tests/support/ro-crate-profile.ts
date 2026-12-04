/**
 * Structural checks for the RO-Crate 1.2 metadata document rules the export must meet: the context URL,
 * the metadata descriptor, the root data entity, unique identifiers, resolvable references, and reachability.
 * The published 1.2 profile has no maintained JavaScript validator, so these rules are asserted here.
 */

const ISO_8601 = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/

type Entity = Record<string, unknown>

function asArray(value: unknown): unknown[] {
  if (value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

function references(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(references)
  if (typeof value === 'object' && value !== null) {
    const id = (value as Entity)['@id']
    return typeof id === 'string' ? [id] : []
  }
  return []
}

/**
 * Check a parsed `ro-crate-metadata.json` against the RO-Crate 1.2 document rules.
 * @param document - parsed metadata document.
 * @returns every violated rule; empty when the document conforms.
 */
export function checkRoCrate12(document: unknown): string[] {
  const problems: string[] = []
  const root = document as Entity
  if (root['@context'] !== 'https://w3id.org/ro/crate/1.2/context') problems.push('@context must be the RO-Crate 1.2 context URL')
  const graph = root['@graph']
  if (!Array.isArray(graph)) return [...problems, '@graph must be an array']
  const entities = graph as Entity[]
  const byId = new Map<string, Entity>()
  for (const entity of entities) {
    const id = entity['@id']
    if (typeof id !== 'string' || id.length === 0) { problems.push('every entity needs a string @id'); continue }
    if (byId.has(id)) problems.push(`duplicate @id ${id}`)
    byId.set(id, entity)
    if (asArray(entity['@type']).length === 0) problems.push(`entity ${id} needs @type`)
  }
  const descriptor = byId.get('ro-crate-metadata.json')
  if (descriptor === undefined) return [...problems, 'metadata descriptor ro-crate-metadata.json is missing']
  if (!asArray(descriptor['@type']).includes('CreativeWork')) problems.push('descriptor must be a CreativeWork')
  if (!references(descriptor.conformsTo).includes('https://w3id.org/ro/crate/1.2')) problems.push('descriptor must conform to https://w3id.org/ro/crate/1.2')
  const about = references(descriptor.about)
  if (about.length !== 1) return [...problems, 'descriptor about must name exactly the root data entity']
  const rootEntity = byId.get(about[0] ?? '')
  if (rootEntity === undefined) return [...problems, 'root data entity is missing']
  if (!asArray(rootEntity['@type']).includes('Dataset')) problems.push('root data entity must be a Dataset')
  for (const property of ['name', 'description', 'license'] as const) {
    if (rootEntity[property] === undefined) problems.push(`root data entity needs ${property}`)
  }
  if (typeof rootEntity.datePublished !== 'string' || !ISO_8601.test(rootEntity.datePublished)) problems.push('root datePublished must be ISO 8601')
  for (const entity of entities) {
    for (const [key, value] of Object.entries(entity)) {
      if (key === '@id' || key === '@type') continue
      for (const target of references(value)) {
        if (!byId.has(target) && !target.includes(':')) problems.push(`entity ${String(entity['@id'])} references missing ${target}`)
      }
    }
  }
  const reachable = new Set<string>([about[0] ?? '', 'ro-crate-metadata.json'])
  const queue = [about[0] ?? '']
  while (queue.length > 0) {
    const entity = byId.get(queue.pop() ?? '')
    if (entity === undefined) continue
    for (const value of Object.values(entity)) {
      for (const target of references(value)) {
        if (!reachable.has(target)) { reachable.add(target); queue.push(target) }
      }
    }
  }
  for (const id of byId.keys()) if (!reachable.has(id)) problems.push(`entity ${id} is not reachable from the root data entity`)
  return problems
}
