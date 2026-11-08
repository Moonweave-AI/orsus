/** Literal native protobuf tags from the current generated Android response messages. */
import protobuf from 'protobufjs'

/** Produce the native existing identity-verification result without inventing a completed check on errors. */
export function nativeIdentity(ongoing = false): Uint8Array {
  return protobuf.Writer.create().uint32(8).bool(ongoing).finish()
}

/** Produce the token fields carried by both login field4 and the refresh response. */
export function nativeToken(accessToken = 'native-access-token-fixture-000001', refreshToken: string | null = 'native-refresh-token-fixture-000001'): Uint8Array {
  const writer = protobuf.Writer.create().uint32(10).string('Bearer').uint32(18).string(accessToken).uint32(24).int64(3600)
  if (refreshToken !== null) writer.uint32(34).string(refreshToken)
  return writer.finish()
}

/** Produce a current existing-account login reply, retaining explicit verification and signup gates. */
export function nativeLogin(userId = 'fixture-owner-uid', options: { verification?: boolean; hasProfile?: boolean; token?: Uint8Array } = {}): Uint8Array {
  return protobuf.Writer.create().uint32(8).bool(options.verification ?? false).uint32(26).string(userId)
    .uint32(34).bytes(options.token ?? nativeToken()).uint32(48).bool(options.hasProfile ?? true).finish()
}

/** Current authoritative daily state uses moment4 and postIds8, independently of Home cards. */
export function nativeState(postIds: string[] = ['native-own-post-0001'], momentId = 'native-moment-0001', errors = false): Uint8Array {
  const writer = protobuf.Writer.create().uint32(34).bytes(protobuf.Writer.create().uint32(10).string(momentId).finish())
  for (const id of postIds) writer.uint32(66).string(id)
  if (errors) writer.uint32(50).bytes(new Uint8Array())
  return writer.finish()
}

/** Fields needed to exercise current native operation membership, author hydration and viewing gates. */
export interface NativeHomePost {
  id: string
  userId: string
  username: string
  caption: string
  momentId?: string
  visibility?: number[]
  sponsored?: boolean
  primaryUrl?: string
  mediaType?: number
  tags?: { targetedUserId: string; type: number; isUntagged?: boolean }[]
}

/** Native current-page producer, with independently encoded generated tags rather than legacy REST JSON. */
export function nativeHome(options: {
  posts?: NativeHomePost[]
  completeFriends?: boolean
  friends?: string[]
  inverse?: boolean
  memberIds?: string[]
  errors?: boolean
  ad?: boolean
} = {}): Uint8Array {
  const posts = options.posts ?? [
    { id: 'native-post-0001', userId: 'friend-uid-0001', username: 'friend', caption: 'First native caption' },
    { id: 'native-post-0002', userId: 'friend-uid-0002', username: 'another', caption: 'Second native caption' },
  ]
  const entities = protobuf.Writer.create()
  const users = new Set<string>()
  for (const post of posts) {
    if (!users.has(post.userId)) {
      entities.uint32(10).bytes(protobuf.Writer.create().uint32(10).string(post.userId).uint32(26).string(post.username).finish())
      users.add(post.userId)
    }
    const media = (url: string) => protobuf.Writer.create().uint32(10).string(url).uint32(32).int32(post.mediaType ?? 1).finish()
    const camera = post.primaryUrl ?? 'https://cdn-us1.bereal.network/Photos/friend-uid/post/photo.webp'
    const value = protobuf.Writer.create().uint32(10).string(post.id).uint32(18).string(post.userId)
      .uint32(26).string(post.momentId ?? 'native-moment-0001').uint32(34).bytes(media(camera)).uint32(42).bytes(media(camera))
      .uint32(106).string(post.caption).uint32(170).bytes(protobuf.Writer.create().uint32(8).int64(1794045600).finish())
    for (const visibility of post.visibility ?? [2]) value.uint32(144).int32(visibility)
    for (const tag of post.tags ?? []) {
      value.uint32(98).bytes(protobuf.Writer.create().uint32(10).string(tag.targetedUserId)
        .uint32(40).bool(tag.isUntagged ?? false).uint32(48).int32(tag.type).finish())
    }
    entities.uint32(18).bytes(value.finish())
  }
  const home = protobuf.Writer.create().uint32(18).bytes(entities.finish())
  if (options.completeFriends !== false) home.uint32(50).bytes(protobuf.Writer.create().int32(13).finish())
  for (const friend of new Set(options.friends ?? posts.map(post => post.userId))) {
    const relation = protobuf.Writer.create().uint32(8).int32(13)
    if (options.inverse) relation.uint32(18).string(friend).uint32(26).string('fixture-owner-uid').uint32(32).bool(true)
    else relation.uint32(26).string(friend)
    home.uint32(26).bytes(relation.finish())
  }
  const add = protobuf.Writer.create()
  for (const id of options.memberIds ?? posts.map(post => post.id)) {
    const sponsored = posts.find(post => post.id === id)?.sponsored ?? false
    add.uint32(10).bytes(protobuf.Writer.create().uint32(10).string(id).uint32(24).bool(sponsored).finish())
  }
  if (options.ad) add.uint32(18).bytes(new Uint8Array())
  home.uint32(34).bytes(protobuf.Writer.create().uint32(10).bytes(add.finish()).finish())
  if (options.errors) home.uint32(42).bytes(new Uint8Array())
  return home.finish()
}
