/** Fixed, synthetic retrieval labels committed before measurement; no user corpus or model-generated oracle. */
import type { MemoryRelationLink } from '@moonweaveai/orsus-experimental-memory'

/** One independently labelled fact; `key` is stable across generated database UUIDs. */
export interface LabelledFact {
  readonly key: string
  readonly statement: string
  readonly entities: readonly string[]
  readonly relations?: readonly MemoryRelationLink[]
}

/** A synthetic retrieval question with its complete relevant-fact set; empty sets test abstention. */
export interface RetrievalCase {
  readonly key: string
  readonly category: 'lexical' | 'paraphrase' | 'short-cjk' | 'alias' | 'multi-hop' | 'no-answer'
  readonly query: string
  readonly entities?: readonly string[]
  readonly relevant: readonly string[]
}

/** Fixed facts distinct from the bulk workload, with explicit multi-hop evidence links. */
export const LABELLED_FACTS: readonly LabelledFact[] = [
  { key: 'release', statement: 'Zephyr release window is Tuesday at 14:30 UTC.', entities: ['Zephyr'] },
  { key: 'database', statement: 'Meridian stores transactional records in PostgreSQL 16.', entities: ['Meridian', 'PostgreSQL'] },
  { key: 'diet', statement: 'Nora avoids all animal products in meals.', entities: ['Nora'] },
  { key: 'timezone', statement: 'Ivo works on Pacific Standard Time.', entities: ['Ivo'] },
  { key: 'accessibility', statement: 'The designer requires navigation that can be operated without a mouse.', entities: ['Designer'] },
  { key: 'resilience', statement: 'The payment service repeats failed requests after an exponentially increasing delay.', entities: ['Payment service'] },
  { key: 'confidential', statement: 'Aurora customer records must remain within the European Union.', entities: ['Aurora'] },
  { key: 'cjk-release', statement: '星河项目每周三发布新版本。', entities: ['星河项目'] },
  { key: 'cjk-cache', statement: '海棠服务缓存保留十分钟。', entities: ['海棠服务'] },
  { key: 'cjk-security', statement: '云杉系统安全审计由凌风负责。', entities: ['云杉系统', '凌风'] },
  { key: 'acronym', statement: 'AI inference for Lumen uses a dedicated GPU pool.', entities: ['Lumen', 'GPU pool'] },
  { key: 'alias', statement: 'SolarKit release owner is Mira.', entities: ['SolarKit', 'Mira'] },
  { key: 'hop-one', statement: 'Aster depends on RelayAuth.', entities: ['Aster', 'RelayAuth'],
    relations: [{ sourceEntity: 'Aster', relation: 'depends_on', targetEntity: 'RelayAuth', multiValued: true }] },
  { key: 'hop-two', statement: 'RelayAuth stores account state in CedarDB.', entities: ['RelayAuth', 'CedarDB'],
    relations: [{ sourceEntity: 'RelayAuth', relation: 'stores_in', targetEntity: 'CedarDB', multiValued: true }] },
  { key: 'hop-three', statement: 'CedarDB is maintained by TeamKestrel.', entities: ['CedarDB', 'TeamKestrel'],
    relations: [{ sourceEntity: 'CedarDB', relation: 'maintained_by', targetEntity: 'TeamKestrel', multiValued: true }] },
]

/** Frozen query labels; paraphrase cases intentionally lack supplied entity names. */
export const RETRIEVAL_CASES: readonly RetrievalCase[] = [
  { key: 'release-exact', category: 'lexical', query: 'Zephyr release window', relevant: ['release'] },
  { key: 'database-exact', category: 'lexical', query: 'Meridian PostgreSQL', relevant: ['database'] },
  { key: 'timezone-exact', category: 'lexical', query: 'Ivo Pacific', relevant: ['timezone'] },
  { key: 'residency-exact', category: 'lexical', query: 'Aurora European Union', relevant: ['confidential'] },
  { key: 'diet-paraphrase', category: 'paraphrase', query: 'Who follows a vegan diet?', relevant: ['diet'] },
  { key: 'accessibility-paraphrase', category: 'paraphrase', query: 'Is keyboard accessibility required?', relevant: ['accessibility'] },
  { key: 'resilience-paraphrase', category: 'paraphrase', query: 'Which component implements exponential backoff retries?', relevant: ['resilience'] },
  { key: 'residency-paraphrase', category: 'paraphrase', query: 'Which application has EU data residency constraints?', relevant: ['confidential'] },
  { key: 'release-short', category: 'short-cjk', query: '发布', relevant: ['cjk-release'] },
  { key: 'cache-short', category: 'short-cjk', query: '缓存', relevant: ['cjk-cache'] },
  { key: 'security-short', category: 'short-cjk', query: '安全', relevant: ['cjk-security'] },
  { key: 'acronym-short', category: 'short-cjk', query: 'AI', relevant: ['acronym'] },
  { key: 'alias-entity', category: 'alias', query: '', entities: ['Helios Suite'], relevant: ['alias'] },
  { key: 'alias-text', category: 'alias', query: 'Helios Suite release owner', relevant: ['alias'] },
  { key: 'two-hop', category: 'multi-hop', query: '', entities: ['Aster'], relevant: ['hop-one', 'hop-two'] },
  { key: 'three-hop', category: 'multi-hop', query: '', entities: ['Aster'], relevant: ['hop-one', 'hop-two', 'hop-three'] },
  { key: 'unknown-marker', category: 'no-answer', query: 'unseenplutoniumquokka', relevant: [] },
  { key: 'unknown-natural', category: 'no-answer', query: 'What is the lunar observatory phone number?', relevant: [] },
]
