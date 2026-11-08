import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave1/a17.ts'

const route = (sourceName: string, flow: string) => publicRoutes.find(item => item.sourceName === sourceName && item.flow === flow)

describe('wave 1 group a17 feeds', () => {
  it('parses Remotive discovery and drops incomplete jobs', () => {
    const parse = route('招聘职位变动', 'F1')!.parse!
    expect(parse(JSON.stringify({
      jobs: [
        { id: 1749306, title: ' Copywriter ', url: 'https://remotive.com/remote-jobs/writing/copywriter-1749306', publication_date: '2026-11-02T20:01:00' },
        { id: 8, title: 'Undated', url: 'https://remotive.com/remote-jobs/writing/undated' },
        { id: 1.5, title: 'Bad', url: 'https://remotive.com/remote-jobs/writing/bad' },
        { id: 0, title: 'Zero', url: 'https://remotive.com/remote-jobs/writing/zero' },
        { id: 2, title: ' ', url: 'https://remotive.com/remote-jobs/writing/blank' },
        { id: 5, title: 5, url: 'https://remotive.com/remote-jobs/writing/number' },
        { id: 3, title: 'Offsite', url: 'https://example.com/job' },
        { id: 4, title: 'Insecure', url: 'http://remotive.com/remote-jobs/writing/insecure' },
        { id: 6, title: 'Auth', url: 'https://user:pass@remotive.com/remote-jobs/writing/auth' },
        { title: 'Missing' },
        'row',
      ],
    }))).toEqual([
      { id: '1749306', title: 'Copywriter', url: 'https://remotive.com/remote-jobs/writing/copywriter-1749306', publishedAt: '2026-11-02T20:01:00' },
      { id: '8', title: 'Undated', url: 'https://remotive.com/remote-jobs/writing/undated' },
    ])
    expect(() => parse('{}')).toThrow('Invalid Remotive jobs')
    expect(() => parse('[]')).toThrow('Invalid Remotive jobs')
  })

  it('parses a Greenhouse board and rejects other flows or ids', () => {
    const adapter = inputSources.get('招聘职位变动')!
    expect(adapter.resolve('airbnb', 'F5')?.href).toBe('https://boards-api.greenhouse.io/v1/boards/airbnb/jobs')
    expect(adapter.resolve('airbnb', 'F1')).toBeUndefined()
    expect(adapter.resolve('AirBnB', 'F5')).toBeUndefined()
    expect(adapter.resolve('a-', 'F5')).toBeUndefined()
    expect(adapter.resolve('../airbnb', 'F5')).toBeUndefined()
    const parse = adapter.parse!
    expect(parse(JSON.stringify({
      jobs: [
        { id: 8345532, title: ' <b>Claims</b> ', absolute_url: 'https://careers.airbnb.com/positions/8345532?gh_jid=8345532', updated_at: '2026-11-02T22:52:56-05:00' },
        { id: 11, title: 'Undated', absolute_url: 'https://careers.airbnb.com/positions/11' },
        { id: 1.5, title: 'Fraction', absolute_url: 'https://careers.airbnb.com/positions/2' },
        { id: 0, title: 'Zero', absolute_url: 'https://careers.airbnb.com/positions/0' },
        { id: 9, title: 'Relative', absolute_url: '/positions/9' },
        { absolute_url: 'https://careers.airbnb.com/positions/10' },
        'row',
      ],
    }))).toEqual([
      { id: '8345532', title: 'Claims', url: 'https://careers.airbnb.com/positions/8345532?gh_jid=8345532', publishedAt: '2026-11-02T22:52:56-05:00' },
      { id: '11', title: 'Undated', url: 'https://careers.airbnb.com/positions/11' },
    ])
    expect(() => parse('{"jobs":{}}')).toThrow('Invalid Greenhouse jobs')
    expect(() => parse('[]')).toThrow('Invalid Greenhouse jobs')
  })

  it('parses Plurk discovery, the anonymous section, and official posts', () => {
    const top = route('Plurk', 'F1')!.parse!
    const anonymous = route('Plurk', 'F3')!.parse!
    const official = route('Plurk', 'F5')!.parse!
    const publicPlurk = { plurk_id: 359273454347467, content_raw: ' 法律系 ', posted: 'Tue, 03 Nov 2026 15:30:07 GMT', limited_to: null }
    expect(top(JSON.stringify({ stats: [[139, publicPlurk], [1, { plurk_id: 36, content: '<b>Hi</b>' }], [2], 'bad', [3, { plurk_id: -1, content_raw: 'no' }]] }))).toEqual([
      { id: '359273454347467', title: '法律系', url: 'https://www.plurk.com/p/3jcny2jwej', publishedAt: 'Tue, 03 Nov 2026 15:30:07 GMT' },
      { id: '36', title: 'Hi', url: 'https://www.plurk.com/p/10' },
    ])
    expect(anonymous(JSON.stringify({ count: 1, pids: [36], '36': { plurk_id: 36, content_raw: 'Anon', limited_to: [0] }, visible: { plurk_id: 36, content_raw: 'Anon' } }))).toEqual([
      { id: '36', title: 'Anon', url: 'https://www.plurk.com/p/10' },
    ])
    expect(official(JSON.stringify([publicPlurk, { content_raw: 'missing id' }, { plurk_id: 1, posted: 1 }, { plurk_id: 1.5, content_raw: 'fraction' }, { plurk_id: 'x', content_raw: 'string' }]))).toEqual([
      { id: '359273454347467', title: '法律系', url: 'https://www.plurk.com/p/3jcny2jwej', publishedAt: 'Tue, 03 Nov 2026 15:30:07 GMT' },
    ])
    expect(() => top('{"year":2026}')).toThrow('Invalid Plurk top replurks')
    expect(() => anonymous('[]')).toThrow('Invalid Plurk anonymous feed')
    expect(() => official('{}')).toThrow('Invalid Plurk official feed')
  })

  it('parses the Pleroma local timeline and drops private or untitled rows', () => {
    const parse = route('Pleroma Akkoma', 'F3')!.parse!
    expect(parse(JSON.stringify([
      { id: 'Abcd12', visibility: 'public', content: '<p>Hello</p>', created_at: '2026-11-04T23:00:24.000Z', account: { display_name: 'Dewoo' } },
      { id: 'Dotty1', visibility: 'public', content: '.', account: { display_name: ' ', username: 'dwaltiz' } },
      { id: 'Secret1', visibility: 'public', sensitive: true, content: '<p>hidden</p>', spoiler_text: 'spoiler' },
      { id: 'Named01', visibility: 'public', sensitive: true, spoiler_text: '', account: { display_name: 'Named' } },
      { id: 'no', visibility: 'public', content: 'short id' },
      { id: 'bad-id', visibility: 'public', content: 'dash' },
      { id: 'Priv01', visibility: 'private', content: 'secret' },
      { id: 'Blank1', visibility: 'public', content: '   ' },
      { visibility: 'public', content: 'no id' },
      { id: 12, visibility: 'public', content: 'numeric' },
      'row',
    ]))).toEqual([
      { id: 'Abcd12', title: 'Hello', url: 'https://pleroma.soykaf.com/notice/Abcd12', publishedAt: '2026-11-04T23:00:24.000Z' },
      { id: 'Dotty1', title: 'dwaltiz', url: 'https://pleroma.soykaf.com/notice/Dotty1' },
      { id: 'Secret1', title: 'spoiler', url: 'https://pleroma.soykaf.com/notice/Secret1' },
      { id: 'Named01', title: 'Named', url: 'https://pleroma.soykaf.com/notice/Named01' },
    ])
    expect(() => parse('{}')).toThrow('Invalid Pleroma local timeline')
  })

  it('parses public Google Calendar events and selected calendar ids', () => {
    const adapter = inputSources.get('Google Calendar更新')!
    const holiday = 'en.usa#holiday@group.v.calendar.google.com'
    expect(adapter.resolve(holiday, 'F5')?.href).toBe('https://calendar.google.com/calendar/ical/en.usa%23holiday%40group.v.calendar.google.com/public/basic.ics')
    expect(adapter.resolve('team@group.calendar.google.com', 'F5')?.href).toBe('https://calendar.google.com/calendar/ical/team%40group.calendar.google.com/public/basic.ics')
    expect(adapter.resolve(holiday, 'F2')).toBeUndefined()
    expect(adapter.resolve('not a calendar', 'F5')).toBeUndefined()
    expect(adapter.resolve('https://evil.example/calendar', 'F5')).toBeUndefined()
    const parse = adapter.parse!
    const body = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'DESCRIPTION:Observance\\nTo hide observances\\, go to Settings',
      ' s > Holidays',
      'UID:1',
      'SUMMARY:Hello\\, world',
      'DTSTART;VALUE=DATE:20210118',
      'URL:https://calendar.google.com/calendar/event?eid=1',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:2',
      'SUMMARY:Insecure',
      'URL:http://calendar.google.com/insecure',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:3',
      'SUMMARY:   ',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'SUMMARY:No uid',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:4',
      'SUMMARY:Undated',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'SUMMARY:Missing end',
    ].join('\r\n')
    expect(parse(body)).toEqual([
      { id: '1', title: 'Hello, world', url: 'https://calendar.google.com/calendar/event?eid=1', publishedAt: '20210118' },
      { id: '2', title: 'Insecure' },
      { id: '4', title: 'Undated' },
    ])
    expect(parse('BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:fold\nSUMMARY:Hello\n\tworld\nEND:VEVENT\n')).toEqual([{ id: 'fold', title: 'Helloworld' }])
    expect(parse('BEGIN:VCALENDAR\n')).toEqual([])
    expect(() => parse('not a calendar')).toThrow('Invalid Google Calendar feed')
    expect(route('Google Calendar更新', 'F5')!.url).toContain('en.usa%23holiday')
  })
})
