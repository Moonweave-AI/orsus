/**
 * Load a workspace module from the same build plane as the snapshot's `orsus` subprocess
 * (`lib/` under `ORSUS_EXAMPLE_MODE=lib`, `src/` otherwise).
 * @param {string} srcPath - Repository-root-relative path to a `.ts` module under `packages/` or `vendor/`.
 * @returns {Promise<Record<string, any>>}
 */
export async function loadFixtureModule(srcPath) {
  const target = process.env.ORSUS_EXAMPLE_MODE === 'lib'
    ? (srcPath.endsWith('/src/index.ts')
      ? `${srcPath.slice(0, -'/src/index.ts'.length)}/lib/index.js`
      : srcPath.replace('/src/', '/lib/types/').replace(/\.ts$/u, '.js'))
    : srcPath
  return import(new URL(`../../${target}`, import.meta.url).href)
}
