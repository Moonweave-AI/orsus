/** Keep public creation updates scoped to the selected Bahamut creator. */
import { expect, it } from 'vitest'
import { getInputAdapter } from '../../src/input-routes.ts'

it('reads unpinned creations from the selected author and rejects another author', async () => {
  const adapter = getInputAdapter('Bahamut巴哈姆特', 'F2')
  const url = adapter?.resolve('Artist01', 'F2')
  if (!url || !adapter?.readFixed) throw new Error('Missing Bahamut creation subscription')
  expect(url.href).toBe('https://api.gamer.com.tw/home/v2/creation_list.php?owner=artist01&page=1&row=30')
  const entry = { userid: 'artist01', csn: '123', title: 'New creation', ctime: '11-06 08:00', content: 'Excerpt', top: '0' }
  const response = (list: readonly unknown[]) => async () => Response.json({ data: { list } })
  await expect(adapter.readFixed(url, response([{ ...entry, csn: '1', top: '1' }, entry]))).resolves.toEqual([
    { id: '123', url: 'https://home.gamer.com.tw/artwork.php?sn=123', title: 'New creation', summary: 'Excerpt' },
  ])
  await expect(adapter.readFixed(url, response([{ ...entry, userid: 'different' }]))).rejects.toThrow('Invalid Bahamut creation or author')
})
