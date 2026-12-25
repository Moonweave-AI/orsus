import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { clientBundle } from '../../client/tsdown.client.ts'

const require = createRequire(import.meta.url)

/** Keep the license of the bundled ZIP writer visible in the published client artifact. */
function zipLicenseBanner(): string {
  const text = readFileSync(join(dirname(require.resolve('fflate/package.json')), 'LICENSE'), 'utf8')
  return ['//! Bundled fflate license notice', ...text.trimEnd().split('\n').map(line => `// ${line}`)].join('\n')
}

export default clientBundle(import.meta.dirname, ['lib/types/index.js'], {
  clientBanner: fileName => /^client\.js$/u.test(fileName) ? zipLicenseBanner() : undefined,
})
