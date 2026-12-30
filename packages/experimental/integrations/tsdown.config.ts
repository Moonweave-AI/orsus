import { defineConfig } from 'tsdown'

/** Share one IntegrationError constructor between the Host, the HTTP client and app plugins. */
export default defineConfig(({ env }) => env?.ORSUS_BUILD_FACE === 'client' ? [] : [
  {
    entry: ['lib/types/index.js'],
    outDir: 'lib',
    deps: { neverBundle: [/[/\\]lib[/\\]types[/\\]errors\.js$/u] },
    outputOptions: { paths: id => /[/\\]errors\.js$/u.test(id) ? './types/errors.js' : id },
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
  },
])
