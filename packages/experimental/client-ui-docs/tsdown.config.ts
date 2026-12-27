import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { clientBundle } from '../../client/tsdown.client.ts'

const require = createRequire(import.meta.url)

/** Keep the license of a bundled library visible in the published client artifact. */
function licenseBanner(name: string): string {
  const text = readFileSync(join(dirname(require.resolve(`${name}/package.json`)), 'LICENSE'), 'utf8')
  return [`//! Bundled ${name} license notice`, ...text.trimEnd().split('\n').map(line => `// ${line}`)].join('\n')
}

export default clientBundle(import.meta.dirname, ['lib/types/index.js'], {
  clientBanner: fileName => /^client\.js$/u.test(fileName) ? ['papaparse', 'fflate'].map(licenseBanner).join('\n') : undefined,
})
