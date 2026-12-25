/** Requests that wait for approval show what an action does without its secret values. */
import { describe, expect, it } from 'vitest'
import { carriesHiddenValue, HIDDEN_VALUE, hideArguments, hideSourceSecrets, hideTextSecrets, sourceLabel, withoutSecrets } from '../src/secret-input.ts'

describe('withoutSecrets', () => {
  it('hides values and keeps names, commands, and addresses', () => {
    expect(withoutSecrets({
      id: 'connector:mail', target: 'https://ada:pw@mail.example/mcp', spec: 'npm:mail',
      headers: { Authorization: 'Bearer t' }, env: { MAIL_TOKEN: 'sk-1' }, secret: 'sk-2',
      source: 'https://example.com/pack', json: '{"mcpServers":{"mail":{"command":"npx","args":["mail"],"env":{"TOKEN":"sk-3"}}}}',
    })).toEqual({
      id: 'connector:mail', target: `https://ada:${HIDDEN_VALUE}@mail.example/mcp`, spec: 'npm:mail',
      headers: { Authorization: HIDDEN_VALUE }, env: { MAIL_TOKEN: HIDDEN_VALUE }, secret: HIDDEN_VALUE,
      source: 'https://example.com/pack', json: `{"mcpServers":{"mail":{"command":"npx","args":["mail"],"env":{"TOKEN":"${HIDDEN_VALUE}"}}}}`,
    })
  })

  it('leaves an input without secrets as it is', () => {
    const input: { name: string; secret?: string } = { name: 'Mail' }
    expect(withoutSecrets(input)).toEqual({ name: 'Mail' })
  })
})

describe('source text', () => {
  it('hides all of a configuration it cannot read, and values that are not records stay readable', () => {
    expect(hideSourceSecrets('{"env": {"TOKEN": "sk-1"')).toBe(HIDDEN_VALUE)
    expect(hideSourceSecrets('{"url":"https://a:pw@b.example","env":null,"timeout":3}')).toBe(`{"url":"https://a:${HIDDEN_VALUE}@b.example","env":null,"timeout":3}`)
  })

  it('names a pasted configuration without quoting it', () => {
    expect(sourceLabel(' {"mcpServers":{}}')).toBe('MCP JSON')
    expect(sourceLabel(' https://ada:pw@git.example/kit ')).toBe(`https://ada:${HIDDEN_VALUE}@git.example/kit`)
    expect(sourceLabel('x'.repeat(80))).toHaveLength(64)
  })
})

describe('secrets in command arguments', () => {
  const args = [
    '-y', 'server', '--api-key', 'k-1', '--token=t-2', '-e', 'GITHUB_TOKEN=g-3', '--header', 'Authorization: Bearer h-4',
    'postgres://ada:p-5@db.example/main', 'https://mcp.example/sse?access_token=q-6&page=2', '--port', '8080', '--verbose',
    '--max-tokens=100', '--no-auth', 'keep',
  ]
  const hidden = [
    '-y', 'server', '--api-key', HIDDEN_VALUE, `--token=${HIDDEN_VALUE}`, '-e', `GITHUB_TOKEN=${HIDDEN_VALUE}`, '--header',
    `Authorization: ${HIDDEN_VALUE}`, `postgres://ada:${HIDDEN_VALUE}@db.example/main`,
    `https://mcp.example/sse?access_token=${HIDDEN_VALUE}&page=2`, '--port', '8080', '--verbose', '--max-tokens=100',
    '--no-auth', 'keep',
  ]

  it('hides them in action input and pasted configuration, and leaves the input itself unchanged', () => {
    const input = { args, json: JSON.stringify({ mcpServers: { mail: { command: 'npx', args } } }) }
    const shown = withoutSecrets(input)
    expect(shown.args).toEqual(hidden)
    expect(JSON.parse(shown.json)).toEqual({ mcpServers: { mail: { command: 'npx', args: hidden } } })
    expect(input.args).toContain('k-1')
  })

  it('hides them in a command line, with quoted values', () => {
    expect(withoutSecrets({ target: 'npx -y server --password "two words" KEY=v-7' }).target)
      .toBe(`npx -y server --password "${HIDDEN_VALUE}" KEY=${HIDDEN_VALUE}`)
    expect(hideSourceSecrets('{"command":"mcp --client-secret=s-8"}')).toBe(`{"command":"mcp --client-secret=${HIDDEN_VALUE}"}`)
  })
})

describe('less common argument forms', () => {
  const H = HIDDEN_VALUE

  it('hides user passwords, camel-case and pass flags, and token addresses', () => {
    expect(hideArguments([
      '-u', 'ada:p-1', '--user=ada:p-2', '--user', 'ada', '-u', 'https://host.example', '--pass', 'p-3', '--sessionKey', 'p-4',
      'https://tok-5@git.example/kit', 'host=db password=p-6', 'postgres://ada:p@ss@db.example/main',
    ])).toEqual([
      '-u', `ada:${H}`, `--user=ada:${H}`, '--user', 'ada', '-u', 'https://host.example', '--pass', H, '--sessionKey', H,
      `https://${H}@git.example/kit`, `host=db password=${H}`, `postgres://ada:${H}@db.example/main`,
    ])
  })

  it('hides secret fields of an inline JSON argument', () => {
    expect(hideArguments(['{"apiKey":"s-1","auth":"oauth","tokenUrl":"https://id.example/token"}', '--config={"password":"s-2"}', '{not json']))
      .toEqual([`{"apiKey":"${H}","auth":"oauth","tokenUrl":"https://id.example/token"}`, `--config={"password":"${H}"}`, '{not json'])
  })

  it('hides a header flag value that has no name, or that is joined to its flag', () => {
    expect(hideArguments(['--header', 'opaque-1', '--header=Authorization: Bearer h-2']))
      .toEqual(['--header', H, `--header=Authorization: ${H}`])
  })

  it('hides secrets in configuration lists, also next to the words of an argument list', () => {
    expect(JSON.parse(hideSourceSecrets('{"servers":[{"apiKey":"k-1","port":1}]}'))).toEqual({ servers: [{ apiKey: H, port: 1 }] })
    expect(JSON.parse(hideSourceSecrets('{"args":["--token","t-2",{"password":"p-3"},7]}')))
      .toEqual({ args: ['--token', H, { password: H }, 7] })
  })

  it('keeps flags that locate a credential readable', () => {
    const args = ['--token-file', '/etc/mail/token.txt', '--auth-type', 'device', '--user', 'ada']
    expect(hideArguments(args)).toEqual(args)
  })

  it('hides an authentication value that an unquoted header spreads over several words', () => {
    expect(hideSourceSecrets('curl --header Authorization: Bearer abcdefgh12345678')).not.toContain('abcdefgh12345678')
  })

  it('hides credentials in an error message', () => {
    expect(hideTextSecrets('refused https://ada:pw@mail.example/mcp?key=k-1')).toBe(`refused https://ada:${H}@mail.example/mcp?key=${H}`)
  })

  it('recognizes a copied placeholder in any configuration field', () => {
    expect(carriesHiddenValue({ args: ['--token', H] })).toBe(true)
    expect(carriesHiddenValue({ json: `{"env":{"A":"${H}"}}` })).toBe(true)
    expect(carriesHiddenValue({ target: 'npx server', args: ['--port', '1'] })).toBe(false)
  })
})
