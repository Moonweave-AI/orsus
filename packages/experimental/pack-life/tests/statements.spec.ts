/** Statement, receipt, and invoice fixtures parse into ledger entries. */

import { describe, expect, it } from 'vitest'
import { cell } from '../src/ledger/table.ts'
import { detectFormat, parseDocument } from '../src/ledger/parse.ts'
import { parsePayExport, parseStatementCsv, parseStatementText } from '../src/ledger/statements.ts'
import { parseReceiptText } from '../src/ledger/receipts.ts'
import { merchantKey } from '../src/ledger/types.ts'
import { fixture, OPTIONS } from './helpers.ts'

const brief = (result: { entries: readonly { merchant: string; date: string; amountMinor: number; currency: string }[] }) =>
  result.entries.map(entry => `${entry.date} ${entry.merchant} ${String(entry.amountMinor)} ${entry.currency}`)

describe('bank and card CSV', () => {
  it('reads charges from a bank export, where money out is negative', () => {
    const result = parseStatementCsv(fixture('bank.csv'), 'bank-csv', OPTIONS)
    expect(brief(result)).toEqual([
      '2026-10-02 STREAMFLIX*MEMBERSHIP 999 USD',
      '2026-11-02 STREAMFLIX*MEMBERSHIP 999 USD',
      '2026-12-02 STREAMFLIX*MEMBERSHIP 1299 USD',
      '2026-12-04 CORNER CAFE 450 USD',
      '2026-12-04 CORNER CAFE 450 USD',
      '2026-11-20 ACME ELECTRIC UTILITY 108520 USD',
    ])
    expect(new Set(result.entries.map(entry => entry.id)).size).toBe(6)
    expect(result.skipped).toBe(2)
    expect(result.problems).toEqual(['Row 9: the date or the amount cannot be read.', 'Row 10: the date or the amount cannot be read.'])
  })

  it('reads purchases from a card export, where charges are positive, with a currency column', () => {
    const result = parseStatementCsv(fixture('card.csv'), 'card-csv', OPTIONS)
    expect(brief(result)).toEqual(['2026-12-01 CLOUDBOX STORAGE 299 USD', '2026-11-15 EURO BAKERY 840 EUR', '2026-11-16 LOCAL BOOKS 2400 USD'])
    expect(result.skipped).toBe(1)
    expect(brief(parseStatementCsv(fixture('card.csv'), 'card-csv', { ...OPTIONS, slashDateOrder: 'dmy' }))[0]).toBe('2026-01-12 CLOUDBOX STORAGE 299 USD')
  })

  it('reads a debit column as spending whatever its sign, and keeps the reference', () => {
    const text = 'Booking Date;Payee;Withdrawal;Credit;Reference\n2026-12-01;Gym Club;-30,00;;REF-1\n2026-12-02;Salary;;100,00;\n'
    const result = parseStatementCsv(text, 'bank-csv', { ...OPTIONS, currency: 'EUR' })
    expect(result.entries).toMatchObject([{ merchant: 'Gym Club', amountMinor: 3000, currency: 'EUR', reference: 'REF-1' }])
    expect(result.skipped).toBe(1)
  })

  it('reports a document without a usable header and stops at the entry limit', () => {
    expect(parseStatementCsv('a,b\n1,2\n', 'bank-csv', OPTIONS)).toEqual({
      entries: [], skipped: 0, problems: ['No header row names a date, a description, and an amount column.'],
    })
    const limited = parseStatementCsv(fixture('bank.csv'), 'bank-csv', { ...OPTIONS, maxRows: 2 })
    expect(limited.entries).toHaveLength(2)
    expect(limited.skipped).toBe(2 + 4)
  })

  it('keeps at most ten problems', () => {
    const rows = Array.from({ length: 15 }, (_, index) => `2026-12-01,Shop ${String(index)},oops`).join('\n')
    expect(parseStatementCsv(`Date,Description,Amount\n${rows}\n`, 'card-csv', OPTIONS).problems).toHaveLength(10)
  })
})

describe('Alipay and WeChat Pay exports', () => {
  it('reads settled payments out of an Alipay export and skips the rest', () => {
    const result = parsePayExport(fixture('alipay.csv'), 'alipay', OPTIONS)
    expect(result.entries).toMatchObject([
      { merchant: '示例面馆', description: '午餐', date: '2026-11-03', amountMinor: 2850, currency: 'CNY', reference: '20261103000001', source: 'alipay' },
      { merchant: '示例商城', amountMinor: 19_900, date: '2026-11-05' },
    ])
    expect(result.skipped).toBe(5)
    expect(result.problems).toEqual(['Row 11: the amount cannot be read.'])
  })

  it('reads a WeChat Pay export with its preamble and symbol amounts', () => {
    const result = parsePayExport(fixture('wechat.csv'), 'wechat', OPTIONS)
    expect(brief(result)).toEqual(['2026-11-02 示例咖啡 3200 CNY', '2026-11-03 示例视频会员 1500 CNY', '2026-12-03 示例视频会员 1800 CNY'])
    expect(result.entries[0]?.description).toBe('咖啡, 拿铁')
    expect(result.skipped).toBe(2)
  })

  it('reports a document without the export header and an entry limit', () => {
    expect(parsePayExport('hello\n', 'wechat', OPTIONS).problems).toHaveLength(1)
    expect(parsePayExport(fixture('wechat.csv'), 'wechat', { ...OPTIONS, maxRows: 1 })).toMatchObject({ skipped: 4 })
  })
})

describe('statement text', () => {
  it('reads transactions from text extracted from a PDF', () => {
    const result = parseStatementText(fixture('statement.txt'), OPTIONS)
    expect(brief(result)).toEqual(['2026-11-03 CLOUDBOX STORAGE 299 USD', '2026-11-05 GREENGROCER MARKET 5420 USD', '2026-11-20 NEWSDAILY DIGITAL 499 USD'])
    expect(result.skipped).toBe(3)
    expect(result.problems).toEqual(['Line 11: the date or the amount cannot be read.'])
  })
})

describe('receipts and invoices', () => {
  it('reads a paid email receipt with its cycle and reference', () => {
    const { entries, problems } = parseReceiptText(fixture('receipt.txt'), 'email-receipt', OPTIONS)
    expect(problems).toEqual([])
    expect(entries).toMatchObject([{
      kind: 'receipt', source: 'email-receipt', merchant: 'Streamflix Billing', date: '2026-12-02', amountMinor: 1299, currency: 'USD',
      paid: true, recurrence: 'monthly', reference: 'R-20261202-01',
    }])
  })

  it('reads an open invoice with a due date and a trial end', () => {
    const { entries } = parseReceiptText(fixture('invoice.txt'), 'email-invoice', OPTIONS)
    expect(entries).toMatchObject([{
      kind: 'invoice', merchant: 'CloudBox Storage', amountMinor: 2900, currency: 'USD', paid: false, dueDate: '2026-12-08',
      trialEnds: '2026-12-10', recurrence: 'yearly', reference: 'INV-5521',
    }])
  })

  it('reads a Chinese receipt in yuan and an invoice marked paid', () => {
    expect(parseReceiptText(fixture('receipt-zh.txt'), 'email-receipt', OPTIONS).entries).toMatchObject([
      { merchant: '示例云盘', date: '2026-12-03', amountMinor: 6800, currency: 'CNY', recurrence: 'monthly' },
    ])
    const paid = parseReceiptText(`${fixture('invoice.txt')}Payment received.\n`, 'email-invoice', OPTIONS)
    expect(paid.entries[0]?.paid).toBe(true)
  })

  it('names what is missing', () => {
    expect(parseReceiptText('hello', 'email-receipt', OPTIONS)).toEqual({ entries: [], skipped: 0, problems: ['The text names no merchant, total, date.'] })
    expect(parseReceiptText('Merchant: A\nDate: 2026-12-01\nTotal: free\n', 'email-receipt', OPTIONS).problems).toEqual(['The text names no total.'])
  })

  it('finds the merchant from an address-only sender, the currency from a code, a symbol, or a word, and the cycle names', () => {
    const base = (from: string, total: string, extra = ''): string => `From: ${from}\nDate: 2026-12-01\nTotal: ${total}\n${extra}`
    expect(parseReceiptText(base('<noreply@shop.example>', '€5.00'), 'email-receipt', OPTIONS).entries[0]).toMatchObject({ merchant: 'shop.example', currency: 'EUR' })
    expect(parseReceiptText(base('"Shop" <a@b.example>', '5.00 RMB'), 'email-receipt', OPTIONS).entries[0]).toMatchObject({ merchant: 'Shop', currency: 'CNY' })
    expect(parseReceiptText(base('a@b.example', '£5.00', 'billed every week'), 'email-receipt', OPTIONS).entries[0]).toMatchObject({ currency: 'GBP', recurrence: 'weekly' })
    expect(parseReceiptText(base('S <a@b.example>', '¥500', 'per quarter'), 'email-receipt', OPTIONS).entries[0]).toMatchObject({ currency: 'JPY', recurrence: 'quarterly' })
    expect(parseReceiptText(base('S <a@b.example>', '50元'), 'email-receipt', OPTIONS).entries[0]).toMatchObject({ currency: 'CNY' })
    expect(parseReceiptText(base('S <a@b.example>', '7.50'), 'email-receipt', { ...OPTIONS, currency: 'CAD' }).entries[0]).toMatchObject({ currency: 'CAD' })
    expect(parseReceiptText(base('S <a@b.example>', '$ 7.50 CR'), 'email-receipt', OPTIONS).entries[0]).toMatchObject({ currency: 'USD' })
  })
})

describe('pay export rows without optional columns', () => {
  it('falls back to the counterparty and omits an empty reference', () => {
    const text = '交易时间,交易对方,收/支,金额\n2026-11-03 12:30:11,示例面馆,支出,28.50\n'
    const [entry] = parsePayExport(text, 'alipay', OPTIONS).entries
    expect(entry).toMatchObject({ merchant: '示例面馆', description: '示例面馆', amountMinor: 2850 })
    expect(entry?.reference).toBeUndefined()
  })

  it('reads a cell beyond a short row as empty', () => {
    expect(cell(['a'], 3)).toBe('')
    expect(cell(['a'], undefined)).toBe('')
    expect(cell([' b '], 0)).toBe('b')
  })
})

describe('format detection and dispatch', () => {
  it('detects the formats that need no name', () => {
    expect(detectFormat(fixture('wechat.csv'))).toBe('wechat')
    expect(detectFormat(fixture('alipay.csv'))).toBe('alipay')
    expect(detectFormat('交易订单号 收/支')).toBe('alipay')
    expect(detectFormat('交易单号 当前状态')).toBe('wechat')
    expect(detectFormat('交易单号')).toBeUndefined()
    expect(detectFormat(fixture('receipt.txt'))).toBe('receipt')
    expect(detectFormat(fixture('invoice.txt'))).toBe('invoice')
    expect(detectFormat(fixture('statement.txt'))).toBe('statement-text')
    expect(detectFormat(fixture('bank.csv'))).toBeUndefined()
  })

  it('dispatches every format and refuses text that matches none', () => {
    for (const [format, file] of [
      ['bank-csv', 'bank.csv'], ['card-csv', 'card.csv'], ['alipay', 'alipay.csv'], ['wechat', 'wechat.csv'],
      ['statement-text', 'statement.txt'], ['receipt', 'receipt.txt'], ['invoice', 'invoice.txt'], ['auto', 'receipt.txt'],
    ] as const) {
      expect(parseDocument(fixture(file), format, OPTIONS).entries.length, format).toBeGreaterThan(0)
    }
    expect(parseDocument(fixture('receipt.txt'), 'auto', OPTIONS).format).toBe('receipt')
    expect(() => parseDocument(fixture('bank.csv'), 'auto', OPTIONS)).toThrow(expect.objectContaining({ code: 'LEDGER_UNSUPPORTED_FORMAT' }) as Error)
  })

  it('groups merchants despite case, width, and trailing references', () => {
    expect(merchantKey('STREAMFLIX*MEMBERSHIP')).toBe(merchantKey('Streamflix *Member'))
    expect(merchantKey('Shop #1234')).toBe('shop')
    expect(merchantKey('ＡＢＣ  Ｓｈｏｐ')).toBe('abc shop')
  })
})
