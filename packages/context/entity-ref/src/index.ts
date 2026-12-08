/**
 * Cordis host service (`ctx.entityRefs`) for extensible entity-reference prefix rules, URI parsing/formatting,
 * and lossless prose reference scanning.
 * @module @moonweaveai/orsus-entity-ref
 */

import { Service, type Context } from '@moonweaveai/cordis'
import {
  DEFAULT_ENTITY_PREFIX_RULES,
  extractEntityRefs,
  formatEntityUri,
  parseEntityUri,
  scanEntityRefs,
  type EntityPrefixRule,
  type EntityRef,
  type EntityRefMatch,
  type ParsedEntityUri,
} from './types.ts'

export {
  DEFAULT_ENTITY_PREFIX_RULES,
  ENTITY_URI_SCHEME,
  LEGACY_ENTITY_URI_SCHEME,
  entityRefKey,
  extractEntityRefs,
  formatEntityMarkdownLink,
  formatEntityUri,
  formatEntityWikilink,
  isEntityUri,
  parseEntityUri,
  replaceEntityRefs,
  scanEntityRefs,
  stripEntityRefLinksToText,
  truncateEntitySafeText,
} from './types.ts'
export type {
  EntityPrefixRule,
  EntityRef,
  EntityRefDisplay,
  EntityRefMatch,
  EntityRefSyntax,
  ParsedEntityUri,
  ScanEntityRefsOptions,
} from './types.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Extensible entity-reference URI codec and shorthand prefix registry. */
    entityRefs: EntityRefRegistry
  }
}

/**
 * Host Cordis service (`ctx.entityRefs`) that maintains extensible shorthand prefix rules on top of
 * {@link DEFAULT_ENTITY_PREFIX_RULES} so domain plugins can register new reference patterns without
 * hardcoding parsers.
 */
export class EntityRefRegistry extends Service {
  private readonly customRules = new Map<string, EntityPrefixRule>()

  /** @param ctx - Host Cordis context. */
  constructor(ctx: Context) {
    super(ctx, 'entityRefs')
  }

  /**
   * Register one shorthand prefix rule (e.g. `BUG-123` -> `task`) and return its Cordis disposer.
   * @param rule - prefix rule descriptor.
   * @returns disposer that unregisters this rule.
   */
  registerPrefix(rule: EntityPrefixRule): () => void {
    if (this.customRules.has(rule.name)) {
      throw new Error(`entity-ref prefix rule '${rule.name}' is already registered`)
    }
    this.customRules.set(rule.name, rule)
    return () => {
      if (this.customRules.get(rule.name) === rule) this.customRules.delete(rule.name)
    }
  }

  /**
   * All active shorthand prefix rules (built-in defaults followed by plugin-registered rules).
   * @returns ordered array of active prefix rules.
   */
  rules(): readonly EntityPrefixRule[] {
    return [...DEFAULT_ENTITY_PREFIX_RULES, ...this.customRules.values()]
  }

  /**
   * Scan text using all registered prefix rules alongside `orsus://` (and legacy `orsus://`) URIs, Markdown links, and wikilinks.
   * @param text - prose or Markdown document.
   * @returns lossless non-overlapping matches.
   */
  scan(text: string): EntityRefMatch[] {
    return scanEntityRefs(text, { rules: this.rules() })
  }

  /**
   * Extract deduplicated entity references from text using all registered prefix rules.
   * @param text - prose or Markdown document.
   * @returns deduplicated entity references.
   */
  extract(text: string): EntityRef[] {
    return extractEntityRefs(text, { rules: this.rules() })
  }

  /**
   * Parse one `orsus://<kind>/<id>` (or legacy `orsus://`) URI.
   * @param raw - raw URI string.
   * @returns parsed components, or undefined when invalid.
   */
  parseUri(raw: string): ParsedEntityUri | undefined {
    return parseEntityUri(raw)
  }

  /**
   * Format one canonical `orsus://<kind>/<id>` URI.
   * @param ref - entity target fields.
   * @returns canonical URI string.
   */
  formatUri(ref: Pick<EntityRef, 'kind' | 'id' | 'spaceId' | 'anchor'>): string {
    return formatEntityUri(ref)
  }
}

export default EntityRefRegistry
