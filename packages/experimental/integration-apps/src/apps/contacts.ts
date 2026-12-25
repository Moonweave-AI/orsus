/**
 * CardDAV address books and contacts (RFC 6352, RFC 6350 / RFC 2426).
 * @module
 */

import { randomUUID } from 'node:crypto'
import type { AppPresentation } from '@moonweaveai/orsus-experimental-integrations'
import { basicAuth, clip, defineApp, operation } from '@moonweaveai/orsus-experimental-integrations/define'
import { IntegrationError } from '@moonweaveai/orsus-experimental-integrations/errors'
import type { AppContext, CheckResult } from '@moonweaveai/orsus-experimental-integrations/types'
import { z } from 'zod'
import {
  davDiscoverHome, davHasResourceType, davPropfind, davRelativePath, davReport, davSafePath, davTarget, davText,
  davTrimmedText, escapeXml, trimSlashes,
} from '../protocols/dav.ts'
import { buildVCard, editVCard, parseVCard, type ContactCardData } from '../protocols/ical.ts'

const CARDDAV_NS = 'urn:ietf:params:xml:ns:carddav'
const CS_NS = 'http://calendarserver.org/ns/'
const ADDRESSBOOK_PROPS = '<D:displayname/><D:resourcetype/><C:addressbook-description/><CS:getctag/>'
const ADDRESSBOOK_NS = `xmlns:C="${CARDDAV_NS}" xmlns:CS="${CS_NS}"`

interface AddressBookCollection {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly ctag: string
}

async function listAddressBooks(context: AppContext): Promise<{
  readonly addressBooks: readonly AddressBookCollection[]
  readonly displayName?: string
}> {
  const discovery = await davDiscoverHome(context.http, context.connection.baseUrl, 'addressbook-home-set', CARDDAV_NS)
  const listing = await davPropfind(context.http, discovery.homePath, '1', ADDRESSBOOK_PROPS, ADDRESSBOOK_NS)
  const addressBooks: AddressBookCollection[] = []
  for (const entry of listing.responses) {
    if (!davHasResourceType(entry.props, 'addressbook')) continue
    const rel = davRelativePath(context.connection.baseUrl, entry.href)
    const id = rel.endsWith('/') || rel === '' ? rel : `${rel}/`
    addressBooks.push({
      id,
      name: davTrimmedText(entry.props['displayname']) ?? (trimSlashes(rel).split('/').at(-1) || 'Contacts'),
      description: davTrimmedText(entry.props['addressbook-description']) ?? '',
      ctag: davTrimmedText(entry.props['getctag']) ?? '',
    })
  }
  return { addressBooks, ...discovery.displayName === undefined ? {} : { displayName: discovery.displayName } }
}

function addressBookPrefixOf(contactPath: string): string {
  const slash = contactPath.lastIndexOf('/')
  return slash < 0 ? '' : contactPath.slice(0, slash + 1)
}

function contactRow(path: string, card: ContactCardData, etag: string | undefined, addressBookId?: string) {
  return {
    addressBook: addressBookId ?? addressBookPrefixOf(path),
    contact: path,
    uid: card.uid,
    fullName: card.fullName,
    givenName: card.givenName,
    familyName: card.familyName,
    emails: [...card.emails],
    phones: [...card.phones],
    organization: card.organization,
    title: card.title,
    note: clip(card.note, 2_000),
    ...etag === undefined ? {} : { etag },
  }
}

const DavPath = z.string().min(1).describe('Address book or contact path returned by this app')

const CreateContactInput = z.strictObject({
  addressBook: DavPath.describe('Address book path from addressbooks.list'),
  fullName: z.string().min(1).max(300).describe('Full display name (FN)'),
  givenName: z.string().max(150).optional().describe('First or given name'),
  familyName: z.string().max(150).optional().describe('Last or family name'),
  emails: z.array(z.string().min(1)).default([]).describe('Email addresses'),
  phones: z.array(z.string().min(1)).default([]).describe('Phone numbers'),
  organization: z.string().max(300).optional().describe('Company or organization name'),
  title: z.string().max(200).optional().describe('Job title'),
  note: z.string().max(4_000).optional().describe('Notes about the contact'),
})

const UpdateContactInput = z.strictObject({
  contact: DavPath.describe('Contact path from contacts.search or contacts.create'),
  fullName: z.string().min(1).max(300).optional().describe('New full display name'),
  givenName: z.string().max(150).optional().describe('New given name'),
  familyName: z.string().max(150).optional().describe('New family name'),
  emails: z.array(z.string().min(1)).optional().describe('Replacement email addresses'),
  phones: z.array(z.string().min(1)).optional().describe('Replacement phone numbers'),
  organization: z.string().max(300).optional().describe('New organization; empty string clears it'),
  title: z.string().max(200).optional().describe('New job title; empty string clears it'),
  note: z.string().max(4_000).optional().describe('New note; empty string clears it'),
  etag: z.string().optional().describe('Optional ETag for conditional update'),
})

function formatCreatePreview(input: z.infer<typeof CreateContactInput>): string {
  const lines = [
    `Create contact in ${input.addressBook}`,
    `Name: ${input.fullName}`,
    ...input.emails.length > 0 ? [`Emails: ${input.emails.join(', ')}`] : [],
    ...input.phones.length > 0 ? [`Phones: ${input.phones.join(', ')}`] : [],
    ...input.organization !== undefined && input.organization !== '' ? [`Organization: ${input.organization}`] : [],
    ...input.title !== undefined && input.title !== '' ? [`Title: ${input.title}`] : [],
    ...input.note !== undefined && input.note !== '' ? ['', input.note] : [],
  ]
  return lines.join('\n')
}

function formatUpdatePreview(input: z.infer<typeof UpdateContactInput>): string {
  const lines = [`Update contact ${input.contact}`]
  if (input.fullName !== undefined) lines.push(`Name: ${input.fullName}`)
  if (input.givenName !== undefined) lines.push(`Given name: ${input.givenName}`)
  if (input.familyName !== undefined) lines.push(`Family name: ${input.familyName}`)
  if (input.emails !== undefined) lines.push(`Emails: ${input.emails.join(', ')}`)
  if (input.phones !== undefined) lines.push(`Phones: ${input.phones.join(', ')}`)
  if (input.organization !== undefined) lines.push(`Organization: ${input.organization}`)
  if (input.title !== undefined) lines.push(`Title: ${input.title}`)
  if (input.note !== undefined) lines.push('', input.note)
  return lines.join('\n')
}

async function checkContacts(context: AppContext): Promise<CheckResult> {
  const { addressBooks, displayName } = await listAddressBooks(context)
  const user = (context.secret('user') ?? '').trim()
  const account = displayName ?? (user !== '' ? user : new URL(context.connection.baseUrl).hostname)
  return {
    account,
    detail: { en: `${addressBooks.length} address books`, zh: `${addressBooks.length} 个通讯录` },
  }
}

/** The Contacts (CardDAV) app. */
export const contacts = defineApp({
  id: 'contacts',
  name: 'Contacts (CardDAV)',
  mark: 'generic:contacts',
  summary: { en: 'Address books and contacts on any CardDAV server', zh: '任意 CardDAV 服务器上的通讯录与联系人' },
  family: 'office',
  cost: 'free',
  server: { kind: 'self-hosted', placeholder: 'https://dav.example.com/' },
  auth: [basicAuth({
    help: {
      en: 'Enter your CardDAV user name and password or app password.',
      zh: '填写 CardDAV 服务器的用户名和密码或应用密码。',
    },
  })],
  operations: [
    operation({
      id: 'addressbooks.list',
      title: { en: 'List address books', zh: '列出通讯录' },
      description: 'List address books available to the signed-in account. Returns each address book path, name, and description.',
      effect: 'read',
      input: z.strictObject({}),
      async run(context) {
        const { addressBooks } = await listAddressBooks(context)
        const more = addressBooks.length > context.maxItems
        return {
          more,
          data: addressBooks.slice(0, context.maxItems).map(book => ({
            id: book.id, name: book.name, description: book.description, ctag: book.ctag,
          })),
        }
      },
    }),
    operation({
      id: 'contacts.search',
      title: { en: 'Search contacts', zh: '搜索联系人' },
      description: 'Search contacts across address books or in one address book by name, email, phone, or organization using a CardDAV '
        + 'addressbook-query report. Empty query lists contacts.',
      effect: 'read',
      input: z.strictObject({
        addressBook: DavPath.optional().describe('Address book path from addressbooks.list; searches all address books when omitted'),
        query: z.string().default('').describe('Text to match against name, email, phone, or organization'),
      }),
      async run(context, input) {
        const targets = input.addressBook !== undefined
          ? [davSafePath(input.addressBook)]
          : (await listAddressBooks(context)).addressBooks.map(book => book.id)
        const needle = input.query.trim()
        const escaped = escapeXml(needle)
        const matchProp = (prop: string): string =>
          `<C:prop-filter name="${prop}">`
          + `<C:text-match collation="i;unicode-casemap" match-type="contains">${escaped}</C:text-match>`
          + '</C:prop-filter>'
        const filterXml = needle === ''
          ? ''
          : `<C:filter test="anyof">${['FN', 'EMAIL', 'TEL', 'ORG'].map(matchProp).join('')}</C:filter>`
        const body = '<?xml version="1.0" encoding="utf-8"?>'
          + `<C:addressbook-query xmlns:D="DAV:" xmlns:C="${CARDDAV_NS}">`
          + `<D:prop><D:getetag/><C:address-data/></D:prop>${filterXml}</C:addressbook-query>`
        const rows: ReturnType<typeof contactRow>[] = []
        for (const target of targets) {
          const bookPath = davSafePath(target)
          const bookId = bookPath.endsWith('/') ? bookPath : `${bookPath}/`
          const report = await davReport(context.http, bookId, '1', body)
          for (const entry of report.multistatus?.responses ?? []) {
            const vcf = davText(entry.props['address-data'])
            if (vcf === undefined) continue
            const parsed = parseVCard(vcf)
            if (parsed === undefined) continue
            const rel = davRelativePath(context.connection.baseUrl, entry.href)
            rows.push(contactRow(rel, parsed, davTrimmedText(entry.props['getetag']), bookId))
          }
        }
        rows.sort((left, right) => left.fullName.localeCompare(right.fullName))
        const more = rows.length > context.maxItems
        return { more, data: rows.slice(0, context.maxItems) }
      },
    }),
    operation({
      id: 'contacts.read',
      title: { en: 'Read a contact', zh: '查看联系人' },
      description: 'Read one contact card by its path. Returns full name, emails, phones, organization, title, note, and ETag.',
      effect: 'read',
      input: z.strictObject({ contact: DavPath.describe('Contact path from contacts.search or contacts.create') }),
      async run(context, input) {
        const contactPath = davSafePath(input.contact)
        const response = await context.http.send({ ...davTarget(contactPath), headers: { accept: 'text/vcard' } })
        const parsed = parseVCard(response.text())
        if (parsed === undefined) {
          throw new IntegrationError('The server answered in an unknown format', 'INTEGRATION_BAD_ANSWER', { problem: 'bad-answer', status: response.status })
        }
        return { data: contactRow(contactPath, parsed, response.headers['etag']) }
      },
    }),
    operation({
      id: 'contacts.create',
      title: { en: 'Create a contact', zh: '新建联系人' },
      description: 'Create a new vCard contact inside an address book collection. Returns the contact path, UID, and ETag.',
      effect: 'write',
      input: CreateContactInput,
      preview: formatCreatePreview,
      async run(context, input) {
        const bookDir = davSafePath(input.addressBook).replace(/\/+$/u, '')
        const uid = randomUUID()
        const contactPath = `${bookDir}/${uid}.vcf`
        const vcf = buildVCard({
          uid,
          fullName: input.fullName,
          ...input.givenName === undefined ? {} : { givenName: input.givenName },
          ...input.familyName === undefined ? {} : { familyName: input.familyName },
          emails: input.emails,
          phones: input.phones,
          ...input.organization === undefined ? {} : { organization: input.organization },
          ...input.title === undefined ? {} : { title: input.title },
          ...input.note === undefined ? {} : { note: input.note },
        })
        const response = await context.http.send({
          ...davTarget(contactPath),
          method: 'PUT',
          headers: { 'if-none-match': '*' },
          body: { type: 'text/vcard; charset=utf-8', data: vcf },
        })
        const locationHeader = response.headers['location']
        const finalPath = locationHeader === undefined ? contactPath : davRelativePath(context.connection.baseUrl, locationHeader)
        const etag = response.headers['etag']
        return {
          data: {
            contact: finalPath,
            uid,
            fullName: input.fullName,
            ...etag === undefined ? {} : { etag },
          },
        }
      },
    }),
    operation({
      id: 'contacts.update',
      title: { en: 'Update a contact', zh: '修改联系人' },
      description: 'Update fields of an existing contact card while preserving its UID and all other properties.',
      effect: 'write',
      input: UpdateContactInput,
      preview: formatUpdatePreview,
      async run(context, input) {
        const contactPath = davSafePath(input.contact)
        const existingRes = await context.http.send({ ...davTarget(contactPath), headers: { accept: 'text/vcard' } })
        const existing = parseVCard(existingRes.text())
        if (existing === undefined) {
          throw new IntegrationError(
            'The server answered in an unknown format',
            'INTEGRATION_BAD_ANSWER',
            { problem: 'bad-answer', status: existingRes.status },
          )
        }
        const vcf = editVCard(existingRes.text(), {
          fullName: input.fullName,
          givenName: input.givenName,
          familyName: input.familyName,
          emails: input.emails,
          phones: input.phones,
          organization: input.organization,
          title: input.title,
          note: input.note,
        })
        const updated = parseVCard(vcf) ?? existing
        const ifMatch = input.etag ?? existingRes.headers['etag']
        const putRes = await context.http.send({
          ...davTarget(contactPath),
          method: 'PUT',
          headers: ifMatch === undefined ? {} : { 'if-match': ifMatch },
          body: { type: 'text/vcard; charset=utf-8', data: vcf },
        })
        const etag = putRes.headers['etag']
        return {
          data: {
            contact: contactPath,
            uid: updated.uid,
            fullName: updated.fullName,
            ...etag === undefined ? {} : { etag },
          },
        }
      },
    }),
    operation({
      id: 'contacts.delete',
      title: { en: 'Delete a contact', zh: '删除联系人' },
      description: 'Permanently delete a contact card from the CardDAV server.',
      effect: 'delete',
      input: z.strictObject({
        contact: DavPath.describe('Contact path from contacts.search'),
        etag: z.string().optional().describe('Optional ETag for conditional delete'),
      }),
      preview: input => `Delete contact ${input.contact}`,
      async run(context, input) {
        const contactPath = davSafePath(input.contact)
        await context.http.send({
          ...davTarget(contactPath),
          method: 'DELETE',
          headers: input.etag === undefined ? {} : { 'if-match': input.etag },
        })
        return { data: { contact: contactPath, deleted: true } }
      },
    }),
  ],
  presentation: {
    accent: '#0082c9',
    views: [
      {
        id: 'contacts',
        title: { en: 'Contacts', zh: '联系人' },
        operation: 'contacts.search',
        input: {},
        empty: { en: 'No contacts', zh: '暂无联系人' },
      },
      {
        id: 'addressbooks',
        title: { en: 'Address books', zh: '通讯录' },
        operation: 'addressbooks.list',
        input: {},
        empty: { en: 'No address books', zh: '暂无通讯录' },
      },
    ],
    results: {
      'addressbooks.list': { kind: 'items', title: 'name', details: ['description'] },
      'contacts.search': { kind: 'items', title: 'fullName', details: ['organization', 'title'] },
      'contacts.read': { kind: 'document', title: 'fullName', text: 'note', format: 'plain' },
    },
    drafts: {
      'contacts.create': { kind: 'entry', place: 'addressBook', title: 'fullName', text: 'note', details: ['organization', 'title'] },
    },
    scope: {
      title: { en: 'Address books', zh: '通讯录' },
      operation: 'addressbooks.list',
      input: {},
      value: 'id',
      label: 'name',
      parameter: 'addressBook',
    },
  } satisfies AppPresentation,
  examples: [
    { en: 'Find the email address and phone number for Alice Chen', zh: '查找 Alice Chen 的邮箱地址和电话号码' },
    { en: 'Add a new contact for our print vendor in the Team address book', zh: '在团队通讯录中为打印服务商新建一条联系人记录' },
    { en: 'Update Bob Lin with his new phone number and role', zh: '更新 Bob Lin 的新电话号码和职务' },
  ],
  tested: 'Radicale 3.9.4',
  check: checkContacts,
})
