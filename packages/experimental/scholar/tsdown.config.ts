import { fileURLToPath } from 'node:url'

import { defineConfig } from 'tsdown'

const HARNESS_ERROR_MODULE = fileURLToPath(new URL('../../llm/llm/src/error.ts', import.meta.url))

/** Build the plugin as a package export and the MCP stdio server as a self-contained bundle. */
export default defineConfig([
  {
    entry: ['lib/types/index.js'],
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
  },
  {
    // The server runs inside environments that hold no node_modules, so every dependency is inlined.
    entry: { 'mcp-server': 'lib/types/mcp-main.js' },
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: false,
    noExternal: [/.*/],
    // License notices of the inlined dependencies stay; their documentation comments do not.
    outputOptions: { comments: { jsdoc: false } },
    plugins: [
      {
        // The llm package index registers the model runtime, which this server does not need and which carries decorator syntax; HarnessError lives in one dependency-free module.
        name: 'scholar-harness-error-only',
        resolveId: (id) => (id === '@moonweaveai/orsus-llm' ? HARNESS_ERROR_MODULE : null),
      },
    ],
  },
])
