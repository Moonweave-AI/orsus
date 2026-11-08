/** Public feeds for wave 1 group a06. */
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

/** Subject codes from the medRxiv alerts list. `all` is the homepage stream and is not a subscription id. */
const medrxivSubjects = new Set<string>([
  'Addiction_Medicine',
  'Allergy_and_Immunology',
  'Anesthesia',
  'Cardiovascular_Medicine',
  'Dentistry_and_Oral_Medicine',
  'Dermatology',
  'Emergency_Medicine',
  'endocrinology',
  'Epidemiology',
  'Forensic_Medicine',
  'Gastroenterology',
  'Genetic_and_Genomic_Medicine',
  'Geriatric_Medicine',
  'Health_Economics',
  'Health_Informatics',
  'Health_Policy',
  'Health_Systems_and_Quality_Improvement',
  'Hematology',
  'hivaids',
  'infectious_diseases',
  'Intensive_Care_and_Critical_Care_Medicine',
  'Medical_Education',
  'Medical_Ethics',
  'Nephrology',
  'Neurology',
  'Nursing',
  'Nutrition',
  'Obstetrics_and_Gynecology',
  'Occupational_and_Environmental_Health',
  'Oncology',
  'Ophthalmology',
  'Orthopedics',
  'Otolaryngology',
  'Pain_Medicine',
  'Palliative_Medicine',
  'Pathology',
  'Pediatrics',
  'Pharmacology_and_Therapeutics',
  'Primary_Care_Research',
  'Psychiatry_and_Clinical_Psychology',
  'Public_and_Global_Health',
  'Radiology_and_Imaging',
  'Rehabilitation_Medicine_and_Physical_Therapy',
  'Respiratory_Medicine',
  'Rheumatology',
  'Sexual_and_Reproductive_Health',
  'Sports_Medicine',
  'Surgery',
  'Toxicology',
  'Transplantation',
  'Urology',
])

function decodeXml(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_, digits: string) => String.fromCodePoint(Number(digits)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function element(block: string, name: string): string | undefined {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(block)
  if (!match?.[1]) return undefined
  const text = decodeXml(match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).replace(/<[^>]+>/g, '').trim()
  return text || undefined
}

function parseCnnNewsSitemap(body: string): readonly ParsedFeedItem[] {
  if (!body.includes('<urlset') || !body.includes('http://www.sitemaps.org/schemas/sitemap/0.9')) {
    throw new Error('Invalid CNN news sitemap')
  }
  return body.split('<url>').slice(1).flatMap((block): ParsedFeedItem[] => {
    const end = block.indexOf('</url>')
    if (end < 0) return []
    const entry = block.slice(0, end)
    const loc = element(entry, 'loc')
    const title = element(entry, 'news:title')
    const publishedAt = element(entry, 'news:publication_date')
    if (!loc || !title || !/^https:\/\/www\.cnn\.com\/\S+$/.test(loc)) return []
    return [{ id: loc, title, url: loc, ...(publishedAt ? { publishedAt } : {}) }]
  })
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'medRxiv', flow: 'F4', url: 'https://connect.medrxiv.org/medrxiv_xml.php?subject=all' },
  { sourceName: 'CNBC', flow: 'F4', url: 'https://www.cnbc.com/id/100727362/device/rss/rss.html' },
  { sourceName: 'CNN', flow: 'F4', url: 'https://www.cnn.com/sitemap/news.xml', parse: parseCnnNewsSitemap },
  { sourceName: 'CNN', flow: 'F5', url: 'https://www.cnn.com/sitemap/news.xml', parse: parseCnnNewsSitemap },
  { sourceName: 'Engadget', flow: 'F4', url: 'https://www.engadget.com/category/news/feed/' },
  { sourceName: 'Nature News', flow: 'F4', url: 'https://www.nature.com/nature.rss' },
  { sourceName: 'Nature News', flow: 'F5', url: 'https://www.nature.com/subjects/scientific-community.rss' },
  { sourceName: 'Nikkei Asia', flow: 'F4', url: 'https://asia.nikkei.com/rss/feed/nar' },
  { sourceName: 'Science Magazine', flow: 'F4', url: 'https://feeds.science.org/rss/science.xml' },
  { sourceName: 'The New York Times', flow: 'F4', url: 'https://rss.nytimes.com/services/xml/rss/nyt/MostViewed.xml' },
  { sourceName: 'The Wall Street Journal', flow: 'F4', url: 'https://feeds.content.dowjones.io/public/rss/RSSWorldNews' },
  { sourceName: 'The Wall Street Journal', flow: 'F5', url: 'https://feeds.content.dowjones.io/public/rss/WSJcomUSBusiness' },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['medRxiv', {
    input: 'community', flows: ['F2'], format: 'xml', fixedOrigin: 'https://connect.medrxiv.org',
    resolve(input, flow) {
      if (flow !== 'F2' || !medrxivSubjects.has(input)) return undefined
      const url = new URL('https://connect.medrxiv.org/medrxiv_xml.php')
      url.searchParams.set('subject', input)
      return url
    },
  }],
])
