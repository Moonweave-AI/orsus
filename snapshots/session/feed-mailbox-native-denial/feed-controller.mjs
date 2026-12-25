/** Load FeedController from the same build plane as the snapshot's orsus subprocess. */
const implementation = process.env.ORSUS_EXAMPLE_MODE === 'lib'
  ? await import('../../../packages/workspace/feed-collector/lib/index.js')
  : await import('../../../packages/workspace/feed-collector/src/index.ts')

export default implementation.default
