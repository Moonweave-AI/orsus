import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { lifeApps } from '../src/apps/life-services.ts'
import { appContext, appServer, run } from './support/app-server.ts'

function app(id: string) {
  const found = lifeApps.find(item => item.id === id)
  if (!found) throw new Error(id)
  return found
}

describe('household services', () => {
  it('exposes only reads and a schema-valid overview for each app', () => {
    for (const entry of lifeApps) {
      for (const op of entry.operations) {
        expect(op.effect).toBe('read')
        expect(z.toJSONSchema(op.input, { io: 'input' })).toMatchObject({ type: 'object' })
        expect(entry.presentation?.results[op.id]).toBeDefined()
      }
      expect(entry.operations[0]?.input.safeParse({}).success).toBe(true)
    }
  })

  it('reads only state, entity and change time, filters before limiting and accepts a single entity', async () => {
    const home = app('home-assistant')
    const row = { entity_id: 'light.hall', state: 'on', last_changed: '2026-01-01T00:00:00Z', attributes: { private: 'excluded' } }
    const server = await appServer(({ path, headers }) => {
      if (headers['authorization'] !== 'Bearer sample') return { status: 401 }
      if (path === '/api/states') return { json: [{ ...row, entity_id: 'sensor.a' }, row, { ...row, entity_id: 'light.b' }] }
      return path === '/api/states/light.hall' ? { json: row } : undefined
    })
    const ctx = appContext(home, { baseUrl: server.url, values: { token: 'sample' }, maxItems: 1 })
    await expect(home.check(ctx)).resolves.toMatchObject({ account: new URL(server.url).host })
    await expect(home.check(appContext(home, { baseUrl: server.url }))).rejects.toMatchObject({ problem: 'signed-out' })
    const result = await run(home, 'states.list', { domain: 'light' }, ctx)
    expect(result).toEqual({ data: [{ entity_id: row.entity_id, state: 'on', last_changed: row.last_changed }], more: true })
    expect((await run(home, 'states.read', { entity: 'light.hall' }, ctx)).data).toEqual(result.data)
    expect(server.received.every(call => call.method === 'GET')).toBe(true)
  })

  it('filters MQTT subscriptions without returning client identities', async () => {
    const broker = app('emqx')
    const server = await appServer(({ path, query, headers }) => path === '/api/v5/subscriptions'
      && query.get('topic') === 'home/temp' && headers['authorization'] === 'Basic ' + Buffer.from('test:sample').toString('base64')
      ? { json: { data: [{ topic: 'home/temp', qos: 1, clientid: 'private' }], meta: { hasnext: true } } } : undefined)
    expect(await run(broker, 'subscriptions.list', { topic: 'home/temp' }, appContext(broker, {
      baseUrl: server.url, values: { user: 'test', password: 'sample' },
    }))).toEqual({ data: [{ topic: 'home/temp', qos: 1 }], more: true })
  })

  it('requires coordinates, requests local dates and rejects misaligned forecast arrays', async () => {
    const weather = app('open-meteo')
    const server = await appServer(({ path, query }) => path === '/v1/forecast' && query.get('timezone') === 'auto' ? {
      json: { daily: { time: ['2026-01-01'], temperature_2m_min: [-1], temperature_2m_max: [8], precipitation_sum: [0] } },
    } : undefined)
    const ctx = appContext(weather, { baseUrl: server.url, values: { latitude: '0', longitude: '-10' }, maxItems: 1 })
    await expect(weather.check(appContext(weather, { baseUrl: server.url }))).rejects.toMatchObject({ code: 'INTEGRATION_INVALID_INPUT' })
    expect(server.received).toHaveLength(0)
    expect(await run(weather, 'forecasts.daily', {}, ctx)).toMatchObject({ data: [{ lowC: -1, highC: 8, rainAndSnowMm: 0 }], more: true })
    expect(server.received[0]?.query.get('longitude')).toBe('-10')
    await expect(run(weather, 'forecasts.daily', { location: { latitude: 10, longitude: 0 }, days: 2 },
      appContext(weather, { baseUrl: server.url }))).rejects.toMatchObject({ problem: 'bad-answer' })
  })

  it('checks the geocoder and credits OpenStreetMap on each result', async () => {
    const maps = app('openstreetmap')
    const server = await appServer(({ path, query }) => {
      if (path === '/status') return { json: { status: 0, message: 'OK' } }
      if (path === '/search' && query.get('q') === '京都') return { json: [{ display_name: '京都', lat: '35', lon: '135' }] }
      return undefined
    })
    const ctx = appContext(maps, { baseUrl: server.url })
    await maps.check(ctx)
    expect(await run(maps, 'places.search', { query: '京都' }, ctx)).toMatchObject({
      data: [{ display_name: '京都', attribution: '© OpenStreetMap contributors' }],
    })
  })

  it('binds the account list to one configured budget without exposing extra fields', async () => {
    const budget = app('actual-budget')
    const server = await appServer(({ path, headers, query }) => path === '/v1/budgets/one/accounts'
      && headers['x-api-key'] === 'sample' && query.get('include_balances') === 'true'
      ? { json: { data: [{ name: 'Checking', clearedBalance: 1200, workingBalance: 1100, bank: 'excluded' }] } } : undefined)
    const ctx = appContext(budget, { baseUrl: server.url, values: { token: 'sample', budget: 'one' } })
    await expect(run(budget, 'accounts.list', { budget: 'two' }, ctx)).rejects.toThrow()
    expect(await run(budget, 'accounts.list', {}, ctx)).toEqual({
      data: [{ name: 'Checking', clearedBalance: 1200, workingBalance: 1100 }], more: false,
    })
  })
})
