/** The VS Code extension host loads the entry point through require. */
exports.activate = async context => {
  const { register } = await import('./extension.mjs')
  register(require('vscode'), context)
}
