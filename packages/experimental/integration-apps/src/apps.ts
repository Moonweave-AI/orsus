/** Every shipped app, in family order. */

import type { AppDefinition, AppFamily } from '@moonweaveai/orsus-experimental-integrations/types'
import { accountCommunicationsApps } from './apps/account-communications.ts'
import { aiApps } from './apps/ai-services.ts'
import { bookstack } from './apps/bookstack.ts'
import { calendar } from './apps/calendar.ts'
import { chatApps } from './apps/chat-services.ts'
import { computeApps } from './apps/compute-services.ts'
import { contacts } from './apps/contacts.ts'
import { declarativeApps } from './apps/declarative.ts'
import { disclosureApps } from './apps/disclosures.ts'
import { experimentServiceApps } from './apps/experiment-services.ts'
import { forgejo } from './apps/forgejo.ts'
import { freshrss } from './apps/freshrss.ts'
import { gitea } from './apps/gitea.ts'
import { github } from './apps/github.ts'
import { gitlab } from './apps/gitlab.ts'
import { grafana } from './apps/grafana.ts'
import { grobid } from './apps/grobid.ts'
import { joplin } from './apps/joplin.ts'
import { knowledgeApps } from './apps/knowledge-services.ts'
import { kroki } from './apps/kroki.ts'
import { lifeApps } from './apps/life-services.ts'
import { localInferenceApps } from './apps/local-inference.ts'
import { mail } from './apps/mail.ts'
import { matrix } from './apps/matrix.ts'
import { mattermost } from './apps/mattermost.ts'
import { mediaNewsApps } from './apps/media-news.ts'
import { mediaSearchApps } from './apps/media-search.ts'
import { meetingApps } from './apps/meetings.ts'
import { metabase } from './apps/metabase.ts'
import { miniflux } from './apps/miniflux.ts'
import { mlflow } from './apps/mlflow.ts'
import { modelToolsApps } from './apps/model-tools.ts'
import { moreMessagingApps } from './apps/more-messaging.ts'
import { networkApps } from './apps/networks.ts'
import { nextcloud } from './apps/nextcloud.ts'
import { ntfy } from './apps/ntfy.ts'
import { obsidian } from './apps/obsidian.ts'
import { officeApps } from './apps/office-services.ts'
import { ollama } from './apps/ollama.ts'
import { openMessagingApps } from './apps/open-messaging.ts'
import { openaiCompatible } from './apps/openai-compatible.ts'
import { openproject } from './apps/openproject.ts'
import { paperless } from './apps/paperless.ts'
import { penpot } from './apps/penpot.ts'
import { pinterest } from './apps/pinterest.ts'
import { plane } from './apps/plane.ts'
import { postgresql } from './apps/postgresql.ts'
import { prometheus } from './apps/prometheus.ts'
import { publicDataApps } from './apps/public-data.ts'
import { publicStatisticsApps } from './apps/public-statistics.ts'
import { pushServiceApps } from './apps/push-services.ts'
import { registrySearchApps } from './apps/registry-search.ts'
import { researchIndexApps } from './apps/research-index.ts'
import { researchNewsApps } from './apps/research-news.ts'
import { s3 } from './apps/s3.ts'
import { searxng } from './apps/searxng.ts'
import { syndication } from './apps/syndication.ts'
import { taskApps } from './apps/task-services.ts'
import { uptimeKuma } from './apps/uptime-kuma.ts'
import { vikunja } from './apps/vikunja.ts'
import { webdav } from './apps/webdav.ts'
import { workflowApps } from './apps/workflow-services.ts'
import { zotero } from './apps/zotero.ts'
import { zulip } from './apps/zulip.ts'

const APP_MARKS: Readonly<Record<string, string>> = {
  // Featured Top 11
  qq: 'qq',
  wechat: 'wechat',
  feishu: 'generic:chat',
  wecom: 'generic:chat',
  slack: 'generic:chat',
  notion: 'notion',
  obsidian: 'obsidian',
  netbird: 'generic:network',
  tailscale: 'tailscale',
  vscode: 'generic:code',
  github: 'github',
  // Simple-icons brand marks for existing apps
  'actual-budget': 'actualbudget',
  bookstack: 'bookstack',
  changedetection: 'changedetection',
  clickup: 'clickup',
  confluence: 'confluence',
  discord: 'discord',
  discourse: 'discourse',
  'docker-engine': 'docker',
  figshare: 'figshare',
  forgejo: 'forgejo',
  freshrss: 'freshrss',
  gitea: 'gitea',
  'github-discussions': 'github',
  gitlab: 'gitlab',
  gitter: 'gitter',
  gmail: 'gmail',
  'google-calendar': 'googlecalendar',
  'google-chat': 'googlechat',
  'google-docs': 'googledocs',
  'google-sheets': 'googlesheets',
  'google-slides': 'googleslides',
  'google-tasks': 'googletasks',
  gradio: 'gradio',
  grafana: 'grafana',
  'home-assistant': 'homeassistant',
  huggingface: 'huggingface',
  imessage: 'imessage',
  'internet-archive': 'internetarchive',
  jira: 'jira',
  jitsi: 'jitsi',
  joplin: 'joplin',
  jupyterlab: 'jupyter',
  kaggle: 'kaggle',
  kakaotalk: 'kakaotalk',
  kroki: 'mermaid',
  kubernetes: 'kubernetes',
  langflow: 'langflow',
  langgraph: 'langgraph',
  line: 'line',
  livekit: 'livekit',
  logseq: 'logseq',
  matrix: 'matrix',
  mattermost: 'mattermost',
  'mcp-registry': 'modelcontextprotocol',
  messenger: 'messenger',
  'meta-ai': 'metaai',
  metabase: 'metabase',
  mlflow: 'mlflow',
  modelscope: 'modelscope',
  mumble: 'mumble',
  nextcloud: 'nextcloud',
  'node-red': 'nodered',
  nomad: 'nomad',
  ntfy: 'ntfy',
  ollama: 'ollama',
  openproject: 'openproject',
  openstreetmap: 'openstreetmap',
  openverse: 'openverse',
  paperless: 'paperlessngx',
  penpot: 'penpot',
  pexels: 'pexels',
  pinterest: 'pinterest',
  plane: 'plane',
  postgresql: 'postgresql',
  prefect: 'prefect',
  prometheus: 'prometheus',
  ray: 'ray',
  rclone: 'rclone',
  'rocket-chat': 'rocketdotchat',
  rsshub: 'rss',
  searxng: 'searxng',
  signal: 'signal',
  siyuan: 'siyuan',
  sketchfab: 'sketchfab',
  syncthing: 'syncthing',
  telegram: 'telegram',
  temporal: 'temporal',
  todoist: 'todoist',
  trello: 'trello',
  unsplash: 'unsplash',
  'uptime-kuma': 'uptimekuma',
  viber: 'viber',
  vikunja: 'vikunja',
  vllm: 'vllm',
  webex: 'webex',
  webrtc: 'webrtc',
  whatsapp: 'whatsapp',
  wikidata: 'wikidata',
  'wikimedia-commons': 'wikimediacommons',
  wikipedia: 'wikipedia',
  xmpp: 'xmpp',
  zenodo: 'zenodo',
  zoom: 'zoom',
  zotero: 'zotero',
  zulip: 'zulip',
  // Specific semantic line icons for protocol/standard/regional apps without a simple-icons brand glyph
  calendar: 'generic:calendar',
  contacts: 'generic:contacts',
  mail: 'generic:mail',
  jmap: 'generic:mail',
  outlook: 'generic:mail',
  s3: 'generic:files',
  webdav: 'generic:files',
  onedrive: 'generic:files',
  sharepoint: 'generic:files',
  headscale: 'generic:network',
  'open-meteo': 'generic:weather',
  'open-vsx': 'generic:package',
  gotify: 'generic:bell',
  apprise: 'generic:bell',
  'web-push': 'generic:bell',
  websub: 'generic:rss',
  miniflux: 'generic:rss',
  'world-bank': 'generic:finance',
  imf: 'generic:finance',
  fred: 'generic:finance',
  oecd: 'generic:finance',
  'sec-edgar': 'generic:finance',
  cninfo: 'generic:finance',
  hkexnews: 'generic:finance',
  'tencent-meeting': 'generic:video',
  xigua: 'generic:video',
  slurm: 'generic:terminal',
}

const FAMILY_FALLBACK_MARK: Readonly<Record<AppFamily, string>> = {
  code: 'generic:code',
  tasks: 'generic:tasks',
  files: 'generic:files',
  pages: 'generic:book',
  office: 'generic:files',
  messages: 'generic:chat',
  design: 'generic:design',
  business: 'generic:finance',
  monitoring: 'generic:network',
  data: 'generic:database',
  search: 'generic:globe',
  research: 'generic:book',
  ai: 'generic:model',
  feeds: 'generic:rss',
  automation: 'generic:workflow',
  identity: 'generic:contacts',
}

function withResolvedMark(app: AppDefinition): AppDefinition {
  const resolved = app.mark ?? APP_MARKS[app.id] ?? FAMILY_FALLBACK_MARK[app.family]
  return app.mark === resolved ? app : { ...app, mark: resolved }
}

const rawApps: readonly AppDefinition[] = [
  forgejo, gitea, github, gitlab,
  openproject, plane, vikunja,
  nextcloud, s3, webdav,
  grobid, zotero,
  searxng,
  kroki, penpot, pinterest,
  metabase, postgresql,
  grafana, prometheus, uptimeKuma,
  mlflow, ollama, openaiCompatible,
  freshrss, miniflux, syndication,
  matrix, mattermost, ntfy, zulip,
  calendar, contacts, mail, paperless,
  bookstack, joplin,
  ...taskApps,
  ...knowledgeApps,
  ...lifeApps,
  ...officeApps,
  ...computeApps,
  ...chatApps,
  ...aiApps,
  obsidian,
  ...networkApps,
  ...mediaSearchApps,
  ...moreMessagingApps,
  ...publicDataApps,
  ...registrySearchApps,
  ...workflowApps,
  ...accountCommunicationsApps,
  ...openMessagingApps,
  ...pushServiceApps,
  ...meetingApps,
  ...modelToolsApps,
  ...publicStatisticsApps,
  ...researchNewsApps,
  ...mediaNewsApps,
  ...disclosureApps,
  ...researchIndexApps,
  ...experimentServiceApps,
  ...localInferenceApps,
  ...declarativeApps,
]

/** Every shipped app. */
export const apps: readonly AppDefinition[] = rawApps.map(withResolvedMark)
