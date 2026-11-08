/** Publication closure follows the package loader's lexical binding. */

import { describe, expect, it } from 'vitest'
import { publicationImports } from './publication-imports.ts'

function specifiers(source: string): string[] {
  return publicationImports('package/lib/client.js', source).map(imported => imported.specifier)
}

describe('publication imports', () => {
  it('collects ESM and unbound CommonJS targets with source locations', () => {
    expect(publicationImports('package/lib/index.js', [
      'import "./style.css";',
      'export { value } from "./shared.js";',
      'import("./lazy.js");',
      'require("./node.js");',
      'require.async("./client.chunk.js");',
      'require("external");',
    ].join('\n'))).toEqual([
      { specifier: './style.css', line: 1 },
      { specifier: './shared.js', line: 2 },
      { specifier: './lazy.js', line: 3 },
      { specifier: './node.js', line: 4 },
      { specifier: './client.chunk.js', line: 5 },
    ])
  })

  it('checks the injected Client loader and captured calls while excluding nested module tables', () => {
    expect(specifiers(`window.__ModuleLoader__.load({ factory: (require, module = { exports: {} }) => {
      require('./shared.js');
      require.async('./lazy.js');
      (() => require('./captured.js'))();
      (function(require) { require('./elk-worker.min.js'); require.async('./internal-lazy.js'); })();
      { const require = localLoader; require('./block-local.js'); }
      function inner() { require('./hoisted.js'); var require = localLoader; }
      return module.exports;
    } });`)).toEqual(['./shared.js', './lazy.js', './captured.js'])
  })

  it('excludes destructured, catch, imported, and arbitrary factory loader bindings', () => {
    expect(specifiers(`import require from 'local-loader';
      require('./local.js');
      function nested({ require }) { require('./destructured.js'); }
      try {} catch (require) { require('./caught.js'); }
      other.load({ factory: require => require('./other-factory.js') });
    `)).toEqual([])
  })

  it('keeps Node createRequire bindings and ignores unrelated functions with that name', () => {
    expect(specifiers(`import { createRequire as nodeRequire } from 'node:module';
      const require = nodeRequire(import.meta.url);
      require('./filesystem.js');
      function nested(createRequire) {
        const require = createRequire('local-table'); require('./table.js');
      }
    `)).toEqual(['./filesystem.js'])
  })
})
