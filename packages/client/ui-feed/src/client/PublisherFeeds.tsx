/** Opt-in public feeds grouped by topic. Choosing a title only fills the editable address. */
import { useState } from 'react'
import { Button, Input } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import css from './FeedPage.module.css'

const topics = [
  {
    titleKey: 'publisherGroupNews',
    feeds: [
      ['publisherChinanews', 'https://www.chinanews.com.cn/rss/scroll-news.xml'],
      ['publisherChinanewsFinance', 'https://www.chinanews.com.cn/rss/finance.xml'],
      ['publisherBbc', 'https://feeds.bbci.co.uk/news/world/rss.xml'],
      ['publisherBbcBusiness', 'https://feeds.bbci.co.uk/news/business/rss.xml'],
      ['publisherGuardian', 'https://www.theguardian.com/business/rss'],
      ['publisherAljazeera', 'https://www.aljazeera.com/xml/rss/all.xml'],
      ['publisherNhkCurrent', 'https://news.web.nhk/n-data/conf/na/rss/cat0.xml'],
      ['publisherNpr', 'https://feeds.npr.org/1001/rss.xml'],
    ],
  },
  {
    titleKey: 'publisherGroupTech',
    feeds: [
      ['publisherIt', 'https://www.ithome.com/rss/'],
      ['publisherSspai', 'https://sspai.com/feed'],
      ['publisherVerge', 'https://www.theverge.com/rss/index.xml'],
      ['publisherWired', 'https://www.wired.com/feed/rss'],
      ['publisherArs', 'https://feeds.arstechnica.com/arstechnica/index'],
      ['publisherMit', 'https://www.technologyreview.com/feed/'],
      ['publisherSpectrum', 'https://spectrum.ieee.org/feeds/feed.rss'],
      ['publisherIeee', 'https://spectrum.ieee.org/feeds/topic/artificial-intelligence.rss'],
      ['publisherIeeeRobot', 'https://spectrum.ieee.org/feeds/topic/robotics.rss'],
      ['publisherW3C', 'https://www.w3.org/news/feed/'],
    ],
  },
  {
    titleKey: 'publisherGroupResearch',
    feeds: [
      ['publisherDeepmind', 'https://deepmind.google/blog/rss.xml'],
      ['publisherGoogleAi', 'https://research.google/blog/rss/'],
      ['publisherMicrosoft', 'https://www.microsoft.com/en-us/research/feed/'],
      ['publisherBair', 'https://bair.berkeley.edu/blog/feed.xml'],
      ['publisherHf', 'https://huggingface.co/blog/feed.xml'],
      ['publisherMitAi', 'https://news.mit.edu/rss/topic/artificial-intelligence2'],
      ['publisherNvidiaMain', 'https://blogs.nvidia.com/feed/'],
      ['publisherNvidiaNews', 'https://nvidianews.nvidia.com/releases.xml'],
      ['publisherMetaAI', 'https://about.fb.com/news/tag/ai/feed/'],
    ],
  },
  {
    titleKey: 'publisherGroupAcademic',
    feeds: [
      ['publisherNeurips', 'https://blog.neurips.cc/feed/'],
      ['publisherICML', 'https://blog.icml.cc/feed/'],
      ['publisherICLR', 'https://blog.iclr.cc/feed/'],
      ['publisherSiggraph', 'https://blog.siggraph.org/feed/'],
      ['publisherPmlr', 'https://proceedings.mlr.press/feed.xml'],
      ['publisherScience', 'https://www.science.org/action/showFeed?type=etoc&feed=rss&jc=science'],
      ['publisherRepec', 'https://blog.repec.org/feed/'],
    ],
  },
  {
    titleKey: 'publisherGroupEconomy',
    feeds: [
      ['publisherBis', 'https://www.bis.org/doclist/all_pressrels.rss'],
      ['publisherBoj', 'https://www.boj.or.jp/en/rss/whatsnew.xml'],
      ['publisherEcb', 'https://www.ecb.europa.eu/rss/press.html'],
      ['publisherRBA', 'https://www.rba.gov.au/rss/rss-cb-media-releases.xml'],
      ['publisherImfData', 'https://sdmxcentral.imf.org/rss.xml'],
      ['publisherEuStatLatest', 'https://ec.europa.eu/eurostat/en/search?p_p_id=estatsearchportlet_WAR_estatsearchportlet&p_p_lifecycle=2&p_p_state=maximized&p_p_mode=view&p_p_resource_id=atom&_estatsearchportlet_WAR_estatsearchportlet_collection=CAT_PREREL'],
      ['publisherIntelIR', 'https://www.intc.com/news-events/press-releases/rss'],
      ['publisherHKEX', 'https://www.hkex.com.hk/Services/RSS-Feeds/The-Stock-Exchange-of-Hong-Kong-Limited?sc_lang=zh-HK'],
    ],
  },
  {
    titleKey: 'publisherGroupPublic',
    feeds: [
      ['publisherUnSdg', 'https://www.un.org/sustainabledevelopment/feed/'],
      ['publisherWtoNews', 'https://www.wto.org/library/rss/latest_news_e.xml'],
      ['publisherWhoIarc', 'https://www.iarc.who.int/feed/?post_type=news-events'],
      ['publisherEUnews', 'https://ec.europa.eu/commission/presscorner/api/rss?language=en'],
      ['publisherNasa', 'https://www.nasa.gov/news-release/feed/'],
      ['publisherUSGS', 'https://www.usgs.gov/news/national-news-release/feed'],
      ['publisherHko', 'https://rss.weather.gov.hk/rss/LocalWeatherForecast_uc.xml'],
      ['publisherUsWeather', 'https://www.nhc.noaa.gov/index-at.xml'],
      ['publisherJPPost', 'https://www.post.japanpost.jp/rss/int.xml'],
    ],
  },
  {
    titleKey: 'publisherGroupFunding',
    feeds: [
      ['publisherNsf', 'https://www.nsf.gov/rss/rss_www_funding.xml'],
      ['publisherNsfGrants', 'https://www.nsf.gov/rss/rss_www_funding_upcoming.xml'],
      ['publisherNsfVacancies', 'https://www.nsf.gov/rss/rss_www_vacancies.xml'],
    ],
  },
  {
    titleKey: 'publisherGroupCommunity',
    feeds: [
      ['publisherGitBlog', 'https://blog.github.com/feed/'],
      ['publisherAnthropicSdk', 'https://github.com/anthropics/anthropic-sdk-python/releases.atom'],
      ['publisherOpenAiSdk', 'https://github.com/openai/openai-python/releases.atom'],
      ['publisherOpenverse', 'https://make.wordpress.org/openverse/feed/'],
      ['publisherWikimedia', 'https://diff.wikimedia.org/feed/'],
      ['publisherInternetArchive', 'https://blog.archive.org/feed/'],
      ['publisherIgn', 'https://www.ign.com/rss/articles/feed'],
      ['publisherAwwwards', 'https://www.awwwards.com/feed/'],
    ],
  },
] as const

const allFeeds = topics.flatMap(topic => [...topic.feeds])

/**
 * Filter by topic or search across all official feeds without contacting any publishers.
 * @param props - localized labels, current URL, selection handler and read progress.
 * @returns topic controls and a list of suggested URLs.
 */
export function PublisherFeeds({ t, value, onSelect, disabled }: PropsLocale<'feed'> & {
  value: string
  onSelect: (url: string) => void
  disabled: boolean
}) {
  const [topic, setTopic] = useState<(typeof topics)[number]>(topics[0])
  const [query, setQuery] = useState('')
  const term = query.trim().toLowerCase()
  const visible = term
    ? allFeeds.filter(([key, url]) => (t(key) + ' ' + new URL(url).hostname).toLowerCase().includes(term))
    : topic.feeds

  return (
    <div className={css.presetRow} role="group" aria-label={t('publisherFeeds')}>
      <span className={css.presetLabel}>{t('publisherFeeds')}</span>
      <Input type="search" aria-label={t('publisherFind')} placeholder={t('publisherFind')} value={query}
        onChange={(event) => { setQuery(event.currentTarget.value) }} />
      <div className={css.presetChips} role="group" aria-label={t('publisherTopics')}>
        {topics.map(group => (
          <Button key={group.titleKey} size="sm" variant={!term && topic === group ? 'secondary' : 'ghost'}
            aria-pressed={!term && topic === group} onClick={() => { setTopic(group); setQuery('') }}>
            {t(group.titleKey)}
          </Button>
        ))}
      </div>
      <div className={css.presetChips}>
        {visible.map(([key, url]) => (
          <Button key={key} size="sm" variant={value === url ? 'primary' : 'secondary'}
            aria-pressed={value === url} disabled={disabled} onClick={() => { onSelect(url) }}>
            {t(key)}
          </Button>
        ))}
        {!visible.length && <span role="status">{t('publisherNoMatch')}</span>}
      </div>
    </div>
  )
}
