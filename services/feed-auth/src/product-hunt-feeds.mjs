/** Recent launches from the signed-in Product Hunt viewer's followed creators and topics. */
import { invalidWorkspaceResponse, workspaceItem, workspaceRequest } from './workspace-request.mjs'

const API = new URL('https://api.producthunt.com/v2/api/graphql')
const ORIGIN = 'https://www.producthunt.com'
const RELATION_LIMIT = 8
const LAUNCH_LIMIT = 14
const SLUG = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
const ID = /^[A-Za-z0-9_:/+=-]{1,160}$/
const VIEWER = 'id isViewer username'
const LAUNCH = 'id name tagline description createdAt url'
const PAGE_INFO = 'pageInfo { hasNextPage endCursor }'
const LAUNCH_PATH = /^\/(?:posts\/[A-Za-z0-9_-]+|products\/[A-Za-z0-9_-]+(?:\/launches\/[A-Za-z0-9_-]+)?)\/?$/

async function readQuery(request, query, variables = {}) {
  const response = await request(API, { query, variables })
  if (!response?.data || typeof response.data !== 'object' || Array.isArray(response.data)
    || (response.errors !== undefined && (!Array.isArray(response.errors) || response.errors.length > 0))) {
    throw invalidWorkspaceResponse()
  }
  return response.data
}

function viewer(data) {
  const user = data.viewer?.user
  if (!user || user.isViewer !== true || typeof user.id !== 'string' || !ID.test(user.id)
    || typeof user.username !== 'string' || !SLUG.test(user.username)) throw new Response(null, { status: 403 })
  return user
}

function nodes(connection, limit) {
  if (!Array.isArray(connection?.nodes) || connection.nodes.length > limit) throw invalidWorkspaceResponse()
  return connection.nodes
}

function productHuntUrl(value) {
  const url = typeof value === 'string' && URL.parse(value)
  if (!url || ![ORIGIN, 'https://producthunt.com'].includes(url.origin) || url.username || url.password) {
    throw invalidWorkspaceResponse()
  }
  return url.pathname.replace(/\/$/, '')
}

function validateFollow(row, kind) {
  if (typeof row?.id !== 'string' || !ID.test(row.id) || row.isFollowing !== true) throw invalidWorkspaceResponse()
  const slug = kind === 'creator' ? row.username : row.slug
  if (typeof slug !== 'string' || !SLUG.test(slug)) throw invalidWorkspaceResponse()
  const path = productHuntUrl(row.url)
  const expected = kind === 'creator' ? '/@' + slug : '/topics/' + slug
  if (path.toLowerCase() !== expected.toLowerCase() || typeof row.name !== 'string' || !row.name.trim()) {
    throw invalidWorkspaceResponse()
  }
}

function launch(row, summary) {
  if (typeof row?.id !== 'string' || !ID.test(row.id)) throw invalidWorkspaceResponse()
  const path = productHuntUrl(row.url)
  if (!LAUNCH_PATH.test(path)) throw invalidWorkspaceResponse()
  const body = typeof row.description === 'string' && row.description.trim() ? row.description : row.tagline
  return { ...workspaceItem(`launch:${row.id}`, row.name, ORIGIN + path, row.createdAt, body), summary }
}

async function topicLaunches(request, topics, launches) {
  if (!topics.length) return
  const fields = topics.map((_, index) => `t${index}`)
  const args = fields.map(field => `$${field}: String!`).join(', ')
  const selections = fields.map(field => `${field}: posts(topic: $${field}, first: ${LAUNCH_LIMIT}, order: NEWEST) {
    nodes { ${LAUNCH} topics(first: 20) { nodes { id } } }
  }`).join('\n')
  const data = await readQuery(request, `query FollowedTopicLaunches(${args}) { ${selections} }`,
    Object.fromEntries(fields.map((field, index) => [field, topics[index].slug])))
  for (const [index, field] of fields.entries()) {
    const topic = topics[index]
    for (const row of nodes(data[field], LAUNCH_LIMIT)) {
      if (!nodes(row?.topics, 20).some(entry => entry?.id === topic.id)) throw invalidWorkspaceResponse()
      const item = launch(row, `Product Hunt · launch in followed topic ${topic.name}`)
      if (!launches.has(item.id)) launches.set(item.id, item)
    }
  }
}

async function* followedPages(read) {
  const cursors = new Set()
  const ids = new Set()
  let after = null
  for (;;) {
    const connection = await read(after)
    const page = nodes(connection, RELATION_LIMIT)
    const next = connection.pageInfo
    if (typeof next?.hasNextPage !== 'boolean') throw invalidWorkspaceResponse()
    for (const row of page) {
      if (ids.has(row?.id)) throw invalidWorkspaceResponse()
      ids.add(row?.id)
    }
    yield page
    if (!next.hasNextPage) return
    const cursor = next.endCursor
    if (!page.length || typeof cursor !== 'string' || !cursor || cursor.length > 4096 || cursors.has(cursor)) {
      throw invalidWorkspaceResponse()
    }
    cursors.add(cursor)
    after = cursor
  }
}

/**
 * Verify the authenticated viewer and return its display handle.
 * @param {string} token - Product Hunt private read grant.
 * @param {typeof fetch} fetcher - Redirect-blocking broker transport.
 * @returns {Promise<string>} The verified viewer handle.
 */
export async function productHuntAccountName(token, fetcher) {
  const request = workspaceRequest(token, fetcher)
  return '@' + viewer(await readQuery(request, `query FeedOwner { viewer { user { ${VIEWER} } } }`)).username
}

/**
 * Read recent launches across the authenticated viewer's followed creators and topics.
 * @param {string} token - Product Hunt private read grant.
 * @param {typeof fetch} fetcher - Redirect-blocking broker transport.
 * @returns {Promise<object[]>} Matching launches in descending publication order.
 */
export async function readProductHuntFeed(token, fetcher) {
  const request = workspaceRequest(token, fetcher)
  let owner
  const creators = followedPages(async after => {
    const data = await readQuery(request, `query FeedCreators($after: String) {
      viewer { user { ${VIEWER}
        following(first: ${RELATION_LIMIT}, after: $after) {
          ${PAGE_INFO} nodes { id name username url isFollowing
            madePosts(first: ${LAUNCH_LIMIT}) { nodes { ${LAUNCH} makers { id } } }
          }
        }
      } }
    }`, { after })
    const user = viewer(data)
    if (owner !== undefined && owner !== user.id) throw new Response(null, { status: 403 })
    owner = user.id
    return user.following
  })
  const launches = new Map()
  for await (const page of creators) {
    for (const creator of page) {
      validateFollow(creator, 'creator')
      for (const post of nodes(creator.madePosts, LAUNCH_LIMIT)) {
        if (!Array.isArray(post?.makers) || !post.makers.some(maker => maker?.id === creator.id)) throw invalidWorkspaceResponse()
        const made = launch(post, `Product Hunt · launch by followed creator @${creator.username}`)
        if (!launches.has(made.id)) launches.set(made.id, made)
      }
    }
  }
  const topics = followedPages(async after => {
    const data = await readQuery(request, `query FeedTopics($owner: ID!, $after: String) {
      viewer { user { ${VIEWER} } }
      topics(first: ${RELATION_LIMIT}, followedByUserid: $owner, after: $after) {
        ${PAGE_INFO} nodes { id name slug url isFollowing }
      }
    }`, { owner, after })
    if (viewer(data).id !== owner) throw new Response(null, { status: 403 })
    return data.topics
  })
  for await (const page of topics) {
    for (const topic of page) validateFollow(topic, 'topic')
    await topicLaunches(request, page, launches)
  }
  return [...launches.values()].sort((left, right) =>
    (right.publishedAt ?? '').localeCompare(left.publishedAt ?? '')).slice(0, LAUNCH_LIMIT)
}
