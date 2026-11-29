// A Standard Schema-shaped Config without importing the built schemastery package into a plain-Node fixture.
export const Config = {
  '~standard': { version: 1, vendor: 'fixture', validate: config => ({ value: { label: 'probe', limit: 1, ...config } }) },
  toJSON: () => ({ type: 'object' }),
}

export function apply(ctx, config) {
  ctx.provide(`probe_${config.label}`, true)
}
