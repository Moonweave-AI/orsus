import { defineConfig } from 'tsdown'

export default defineConfig(Object.entries({
  index: 'lib/types/index.js',
  api: 'lib/types/api.js',
  bridge: 'lib/types/bridge.js',
  'native-client': 'lib/types/native-client.js',
  protocol: 'lib/types/protocol.js',
  'tree-diff': 'lib/types/tree-diff.js',
  router: 'lib/types/router.js',
  'skill-compiler': 'lib/types/skill-compiler.js',
  'mcp-server': 'lib/types/mcp-server.js',
  'drivers/windows-driver': 'lib/types/drivers/windows-driver.js',
  'drivers/linux-driver': 'lib/types/drivers/linux-driver.js',
}).map(([name, path]) => ({
  entry: { [name]: path },
  outDir: 'lib', format: ['esm'], platform: 'node', target: 'es2024',
  fixedExtension: false, dts: false, clean: false,
})))
