/**
 * Polymorphic entity surface plugin, node half. Pure browser UI plugin: the
 * empty apply keeps the plugin declarable in cordis.yml; the browser runtime
 * loads `exports["./client"]` via `dsh.client`.
 * @module @moonweaveai/cantilune-client-ui-entity-surface
 */

/** Host plugin body — no host-side behavior for this browser surface plugin. */
export function apply(): void {}
