// Bundle row of the local fixture capability: registers one tool. Import-free because the Loader resolves entry
// modules through Node's ESM resolver, which cannot see this workspace's TypeScript sources.
export const name = 'diagram-render'
export const inject = ['tools']

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register({
    name: 'diagram_render',
    description: 'Render a diagram description to SVG.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
    execute: () => Promise.resolve('<svg id="fixture"/>'),
  }))
}
