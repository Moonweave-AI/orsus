import { defineConfig } from 'tsdown'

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
  },
])
