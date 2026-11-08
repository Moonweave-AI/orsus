import assert from 'node:assert/strict'
import { test } from 'node:test'
import { signPlurkRequest } from '../src/plurk-feeds.mjs'

test('signs the OAuth 1.0a HMAC-SHA1 protected resource example', async () => {
  const header = await signPlurkRequest(new URL('http://photos.example.net/photos?file=vacation.jpg&size=original'), {
    key: 'dpf43f3p2l4k3l03', secret: 'kd94hf93k423kf44',
  }, { key: 'nnch734d00sl2jdk', secret: 'pfkkdhi9sl3r4s00' }, {
    oauth_timestamp: '1191242096', oauth_nonce: 'kllo9940pd9333jh', oauth_version: '1.0',
  })
  assert.match(header, /oauth_signature="tR3%2BTy81lMeYAr%2FFid0kMTYa%2FWM%3D"/)
})
