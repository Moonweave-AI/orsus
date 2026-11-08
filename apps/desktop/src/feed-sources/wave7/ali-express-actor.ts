/** AliExpress account identity from its current first-party account-page response. */
import { FeedUnavailableError, type FeedPageActor } from '../../feed-descriptor.ts'

/** The account renderer consumes the sole info component's server-returned userId. */
export const aliExpressActorPage: FeedPageActor = {
  url: 'https://www.aliexpress.com/account/index.html',
  async verifyActor(page) {
    const actor: unknown = await page.evaluate(`(async () => {
      if (location.origin === 'https://login.aliexpress.com') return null;
      if (location.origin !== 'https://www.aliexpress.com' || location.pathname !== '/account/index.html') {
        throw new Error('Unexpected AliExpress account page');
      }
      const config = Reflect.get(window, '_dida_config_');
      if (config?.pageName !== 'an-account' || !/^[a-f0-9]{32}$/.test(config.pageVersion)
        || config.needLogin !== true || typeof config.data?.timeZone !== 'string') {
        throw new Error('AliExpress account page has no current profile request');
      }
      const url = new URL('/fn/an-account/index', location.origin);
      url.searchParams.set('pageVersion', config.pageVersion);
      url.searchParams.set('needLogin', 'true');
      url.searchParams.set('timeZone', config.data.timeZone);
      const response = await fetch(url.href, { credentials: 'include', redirect: 'error', cache: 'no-store' });
      if (!response.ok) throw new Error('AliExpress account request failed');
      const body = await response.json();
      if (body?.success === false && body.errorMessage === 'NOT_LOGIN' && body.data?.errorCode === 401) return null;
      const model = body?.data;
      if (body?.success !== true || !model?.data || !model.hierarchy?.structure
        || typeof model.hierarchy.root !== 'string') throw new Error('Invalid AliExpress account response');
      const children = model.hierarchy.structure[model.hierarchy.root];
      if (!Array.isArray(children)) throw new Error('AliExpress account has no component hierarchy');
      const info = children.map(id => model.data[id]).filter(component => component?.type === 'info');
      if (info.length !== 1 || !info[0].fields?.info) throw new Error('AliExpress account has no unique profile');
      const profile = info[0].fields.info;
      if (profile.isGuAeGuest) return null;
      const id = profile.userId;
      if (id === undefined || id === null || id === '') return null;
      if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) return String(id);
      if (typeof id !== 'string' || !/^[1-9][0-9]{0,19}$/.test(id)) throw new Error('Invalid AliExpress account identifier');
      return id;
    })()`)
    if (actor === null) return null
    if (typeof actor !== 'string' || !/^[1-9][0-9]{0,19}$/u.test(actor)) {
      throw new FeedUnavailableError('AliExpress did not return a current account identifier')
    }
    return actor
  },
}
