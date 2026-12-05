import { defineConfig } from 'tsdown'

/** Build the runtime as self-contained package exports: the pack entry and its evaluation suite. */
export default defineConfig(['index', 'suite'].map(entry => ({
  entry: [`lib/types/${entry}.js`],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
})))
