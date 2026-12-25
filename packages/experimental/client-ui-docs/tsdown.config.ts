import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { clientBundle } from '../../client/tsdown.client.ts'

const require = createRequire(import.meta.url)

/** Keep the license of the bundled CSV parser visible in the published client artifact. */
function csvLicenseBanner(): string {
  const text = readFileSync(join(dirname(require.resolve('papaparse/package.json')), 'LICENSE'), 'utf8')
  return ['//! Bundled papaparse license notice', ...text.trimEnd().split('\n').map(line => `// ${line}`)].join('\n')
}

export default clientBundle(import.meta.dirname, ['lib/types/index.js'], {
  clientBanner: fileName => /^client\.js$/u.test(fileName) ? csvLicenseBanner() : undefined,
})
