/** External Cloudflare Worker entry point for a single WebSub subscription. */
import { DurableObject } from 'cloudflare:workers'
import { createWebSubGateway } from '../../src/apps/websub-gateway.ts'

interface Env {
  SUBSCRIBER: DurableObjectNamespace<Subscriber>
  HUB: string
  TOPIC: string
  CALLBACK: string
  CONTROL: string
  SECRET: string
}

/** One WebSub topic and lease per named object. */
export class Subscriber extends DurableObject<Env> {
  async fetch(request: Request) {
    const kv = this.ctx.storage.kv
    return createWebSubGateway({
      feed: 'news', hub: this.env.HUB, topic: this.env.TOPIC,
      callback: this.env.CALLBACK, token: this.env.CONTROL, secret: this.env.SECRET,
      maxBytes: 1048576, verificationMs: 300000, requestMs: 15000,
    }, {
      read: () => kv.get('state'),
      write: state => kv.put('state', state),
    })(request)
  }
}

/** Forward management calls and hub callbacks to the same subscriber. */
export default {
  fetch(request: Request, env: Env) {
    return env.SUBSCRIBER.getByName('news-v1').fetch(request)
  },
}
