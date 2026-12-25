/** Every shipped app, in family order. */

import type { AppDefinition } from '@moonweaveai/orsus-experimental-integrations/types'
import { bookstack } from './apps/bookstack.ts'
import { calendar } from './apps/calendar.ts'
import { contacts } from './apps/contacts.ts'
import { forgejo } from './apps/forgejo.ts'
import { freshrss } from './apps/freshrss.ts'
import { gitea } from './apps/gitea.ts'
import { github } from './apps/github.ts'
import { gitlab } from './apps/gitlab.ts'
import { grafana } from './apps/grafana.ts'
import { grobid } from './apps/grobid.ts'
import { joplin } from './apps/joplin.ts'
import { kroki } from './apps/kroki.ts'
import { mail } from './apps/mail.ts'
import { matrix } from './apps/matrix.ts'
import { mattermost } from './apps/mattermost.ts'
import { metabase } from './apps/metabase.ts'
import { miniflux } from './apps/miniflux.ts'
import { mlflow } from './apps/mlflow.ts'
import { nextcloud } from './apps/nextcloud.ts'
import { ntfy } from './apps/ntfy.ts'
import { ollama } from './apps/ollama.ts'
import { openaiCompatible } from './apps/openai-compatible.ts'
import { openproject } from './apps/openproject.ts'
import { paperless } from './apps/paperless.ts'
import { penpot } from './apps/penpot.ts'
import { plane } from './apps/plane.ts'
import { postgresql } from './apps/postgresql.ts'
import { prometheus } from './apps/prometheus.ts'
import { s3 } from './apps/s3.ts'
import { searxng } from './apps/searxng.ts'
import { uptimeKuma } from './apps/uptime-kuma.ts'
import { vikunja } from './apps/vikunja.ts'
import { webdav } from './apps/webdav.ts'
import { zotero } from './apps/zotero.ts'
import { zulip } from './apps/zulip.ts'

/** Every shipped app. */
export const apps: readonly AppDefinition[] = [
  forgejo, gitea, github, gitlab,
  openproject, plane, vikunja,
  nextcloud, s3, webdav,
  grobid, zotero,
  searxng,
  kroki, penpot,
  metabase, postgresql,
  grafana, prometheus, uptimeKuma,
  mlflow, ollama, openaiCompatible,
  freshrss, miniflux,
  matrix, mattermost, ntfy, zulip,
  calendar, contacts, mail, paperless,
  bookstack, joplin,
]
