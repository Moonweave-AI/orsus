import { defineConfig } from 'tsdown'

/** Build the Host plugin as a self-contained package root; the monitor export is the emitted module tree. */
export default defineConfig({
  entry: ['lib/types/index.js'],
  outDir: 'lib',
  format: ['esm'],
  platform: 'node',
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  clean: false,
})
