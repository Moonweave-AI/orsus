/** Resolve publication imports without treating a bundled module loader as the package loader. */

import ts from 'typescript'

/** One relative import and its location in an emitted JavaScript file. */
export interface PublicationImport {
  readonly specifier: string
  readonly line: number
}

/**
 * Collect relative ESM imports and calls to the package's Node or Client loader.
 * Locally bound loaders, including nested Browserify require parameters, own
 * their module tables and do not resolve against the publication directory.
 * @param file - Published JavaScript filename used for parsing and symbol binding.
 * @param sourceText - Emitted JavaScript bytes.
 * @returns Relative filesystem or Client chunk dependencies in source order.
 */
export function publicationImports(file: string, sourceText: string): PublicationImport[] {
  const source = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const options: ts.CompilerOptions = { allowJs: true, noLib: true, noResolve: true, types: [] }
  const host = ts.createCompilerHost(options)
  host.getSourceFile = name => name === file ? source : undefined
  const checker = ts.createProgram([file], options, host).getTypeChecker()
  const imports: PublicationImport[] = []
  const record = (node: ts.Node, literal: ts.Expression | undefined): void => {
    if (literal === undefined || !ts.isStringLiteralLike(literal) || !literal.text.startsWith('.')) return
    imports.push({ specifier: literal.text, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 })
  }
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      record(node, node.moduleSpecifier)
    } else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        record(node, node.arguments[0])
      } else {
        const expression = node.expression
        const loader = ts.isIdentifier(expression) ? expression
          : ts.isPropertyAccessExpression(expression) && expression.name.text === 'async'
            && ts.isIdentifier(expression.expression) ? expression.expression : undefined
        if (loader?.text === 'require' && isPackageRequire(loader, checker)) record(node, node.arguments[0])
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return imports
}

function isPackageRequire(identifier: ts.Identifier, checker: ts.TypeChecker): boolean {
  const symbol = checker.getSymbolAtLocation(identifier)
  if (symbol?.declarations === undefined) return true
  return symbol.declarations.some((declaration) => {
    if (ts.isParameter(declaration)) return isClientFactoryParameter(declaration)
    if (!ts.isVariableDeclaration(declaration) || declaration.initializer === undefined
      || !ts.isCallExpression(declaration.initializer)) return false
    const factory = declaration.initializer.expression
    if (!ts.isIdentifier(factory)) return false
    return checker.getSymbolAtLocation(factory)?.declarations?.some((imported) => {
      if (!ts.isImportSpecifier(imported) || (imported.propertyName ?? imported.name).text !== 'createRequire') return false
      const statement = imported.parent.parent.parent
      return ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)
        && ['node:module', 'module'].includes(statement.moduleSpecifier.text)
    }) === true
  })
}

function isClientFactoryParameter(parameter: ts.ParameterDeclaration): boolean {
  const factory = parameter.parent
  if ((!ts.isArrowFunction(factory) && !ts.isFunctionExpression(factory)) || factory.parameters[0] !== parameter) return false
  const property = factory.parent
  if (!ts.isPropertyAssignment(property) || property.name.getText() !== 'factory') return false
  const object = property.parent
  const call = object.parent
  if (!ts.isObjectLiteralExpression(object) || !ts.isCallExpression(call) || call.arguments[0] !== object) return false
  const method = call.expression
  if (!ts.isPropertyAccessExpression(method) || method.name.text !== 'load') return false
  const loader = method.expression
  return ts.isPropertyAccessExpression(loader) && loader.name.text === '__ModuleLoader__'
    && ts.isIdentifier(loader.expression) && loader.expression.text === 'window'
}
