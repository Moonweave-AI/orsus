---
description: "Connect accounts to Orsus, read data, review proposed changes and subscribe to updates."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-integration-apps

English | [中文](README.zh.md)

## Summary

Connect a self-hosted service or an account from the Apps tab in Plugins. Members can browse live content, limit which operations an agent can use and trigger automations on supported events. Writes, sends and deletions require approval by default. Connections use `@moonweaveai/orsus-experimental-integrations`, which stores secrets in the credential store.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to load it

Load this package alongside [@moonweaveai/orsus-experimental-integrations](../integrations/README.md) whenever members and agents should connect accounts for the shipped products rather than only browsing the catalogue or mounting custom app plugins. Omit it when a deployment registers only its own app definitions.

### Minimal configuration

The plugin requires the `integrations` service and takes no configuration fields of its own. Mount both plugins in `cordis.yml` (the `org-system-profile` bundle mounts both together):

```yaml
- name: '@moonweaveai/orsus-experimental-integrations'
- name: '@moonweaveai/orsus-experimental-integration-apps'
```

### Registered apps

The definitions exported by [src/apps.ts](src/apps.ts) register into `ctx.integrations`. Operations that change state carry an effect tag (`write`, `send`, or `delete`) and require approval by default unless the member changes the rule on the connection; read-only apps perform no writes. Every registered app supplies one to three live views, and apps marked with a scope let members limit agents to chosen parts of an account. A chosen folder includes what lies below it, reached by naming that folder and a path inside it. While schemas are chosen, `query.select` is refused.

| App | What a person can do | How to sign in | Operations that change something | Changes that start automations | Live content |
|---|---|---|---|---|---|
| Forgejo (`forgejo`) | Search repos and issues; read issues, PRs, and files; open, comment on, or close issues; merge PRs | Access token (`token`) | `issues.create` (send), `issues.comment` (send), `issues.set-state` (write), `pull-requests.merge` (write) | Poll + webhook: `issue.opened`, `pull-request.opened`, `comment.added` (webhook only) | Yes: Pull requests, Issues, Repositories (scope: Repositories) |
| Gitea (`gitea`) | Search repos and issues; read issues, PRs, and files; open, comment on, or close issues; merge PRs | Access token (`token`) | `issues.create` (send), `issues.comment` (send), `issues.set-state` (write), `pull-requests.merge` (write) | Poll + webhook: `issue.opened`, `pull-request.opened`, `comment.added` (webhook only) | Yes: Pull requests, Issues, Repositories (scope: Repositories) |
| GitHub (`github`) | Search repos and code; read issues, PRs, and files; open, comment on, or close issues; merge PRs | Access token (`token`); defaults to `https://api.github.com` (editable) | `issues.create` (send), `issues.comment` (send), `issues.set-state` (write), `pull-requests.merge` (write) | Poll + webhook: `issue.opened`, `pull-request.opened`, `comment.added` (webhook only) | Yes: Pull requests, Issues, Repositories (scope: Repositories) |
| GitLab (`gitlab`) | Search projects; read issues, MRs, and files; open, comment on, or close issues; comment on or merge MRs | Access token (`token`) | `issues.create` (send), `issues.comment` (send), `issues.set-state` (write), `merge-requests.comment` (send), `merge-requests.merge` (write) | Poll + webhook: `issue.opened`, `merge-request.opened`, `comment.added` (webhook only) | Yes: Merge requests, Assigned issues, Projects (scope: Projects) |
| OpenProject (`openproject`) | List projects and statuses; list, read, create, update, comment on, and delete work packages | API token (`token`) | `work-packages.create` (write), `work-packages.update` (write), `work-packages.comment` (send), `work-packages.delete` (delete) | Poll: `work-package.created`, `work-package.updated` | Yes: Open work packages, Closed, Projects (scope: Projects) |
| Plane (`plane`) | List projects and states; list, search, read, create, update, comment on, and delete work items | Workspace slug and access token (`workspace`, `token`) | `work-items.create` (write), `work-items.update` (write), `work-items.comment` (send), `work-items.delete` (delete) | Webhook only: `work-item.created`, `work-item.updated`, `comment.created` | Yes: Work items, Urgent, Projects (scope: Projects) |
| Vikunja (`vikunja`) | List and create projects; list labels; list, read, create, update, comment on, and delete tasks | Access token (`token`) | `projects.create` (write), `tasks.create` (write), `tasks.update` (write), `tasks.comment` (send), `tasks.delete` (write) | Poll + webhook: `task.created`, `task.updated` (webhook only), `task.comment.created` (webhook only) | Yes: Open tasks, Upcoming (row action `tasks.update`), Projects (scope: Projects) |
| Nextcloud (`nextcloud`) | Browse, inspect, read, write, move, and delete WebDAV files and folders; list shares and activity | User name and app password (`user`, `password`) | `files.write` (write), `folders.create` (write), `files.move` (write), `files.delete` (delete) | Poll: `activity.recorded` | Yes: Files, Shared, Activity (scope: Folders) |
| S3 Storage (`s3`) | List buckets and objects; inspect, read, write, and delete objects on S3-compatible storage | Access key ID, secret access key, optional region (`accessKeyId`, `secretAccessKey`, `region`) | `objects.write` (write), `objects.delete` (delete) | None | Yes: Buckets (scope: Buckets) |
| WebDAV (`webdav`) | Browse, inspect, read, write, create folders, move, and delete files on any RFC 4918 WebDAV server | Password (`user`, `password`), access token (`token`), or no sign-in (`none`) | `files.write` (write), `folders.create` (write), `files.move` (write), `files.delete` (delete) | None | Yes: Files, Folders (scope: Folders) |
| GROBID (`grobid`) | Check service status; parse scholarly citations, dates, affiliations, and author names into TEI or BibTeX | No sign-in (`none`) | None (read-only) | None | Yes: Service status |
| Zotero (`zotero`) | List and read items, child items, collections, tags, and saved searches in a local Zotero library | No sign-in (`none`) | None (read-only) | Poll: `item.changed` | Yes: New papers, Collections, Notes (scope: Collections) |
| SearXNG (`searxng`) | Run web, news, and image searches; fetch suggestions; read instance config and health | No sign-in (`none`) or password (`user`, `password`) | None (read-only) | None | Yes: Engines, Health |
| Kroki (`kroki`) | Check server health; render Mermaid, PlantUML, GraphViz, D2, and other plain-text diagrams | No sign-in (`none`) | None (read-only) | None | Yes: Engines |
| Penpot (`penpot`) | List teams and projects; list, search, read, create, rename, and delete design files; reply to comments | Access token (`token`) | `files.create` (write), `files.rename` (write), `files.delete` (delete), `comments.reply` (send) | None | Yes: Projects, Teams (scope: Projects) |
| Metabase (`metabase`) | Search items; list databases and collections; read dashboards and questions; run queries; manage collections and cards | Access token (`token`) | `collections.create` (write), `dataset.query` (write), `cards.create` (write), `cards.delete` (delete) | None | Yes: Dashboards, Questions, Databases |
| PostgreSQL (`postgresql`) | List schemas and tables; describe columns, constraints, and indexes; sample rows; run read-only `SELECT` SQL | Database credentials (`host`, optional `port`, `database`, `user`, `password`, optional `tls`) | None (read-only) | None | Yes: Tables, Schemas (scope: Schemas) |
| Grafana (`grafana`) | Search and read dashboards; list data sources, annotations, alerts, and silences; create or delete annotations and silences | Access token (`token`) | `annotations.create` (write), `annotations.delete` (delete), `silences.create` (write), `silences.delete` (delete) | Poll + webhook: `alert.firing`, `alert.resolved` (webhook only) | Yes: Alerts, Dashboards, Silences (scope: Dashboards) |
| Prometheus (`prometheus`) | Run instant and range PromQL queries; find series; list labels and values; read alerts, rules, and targets; reload config | Password (`user`, `password`), access token (`token`), or no sign-in (`none`) | `config.reload` (write) | Poll: `alert.firing` | Yes: Alerts, Targets, Rules |
| Uptime Kuma (`uptime-kuma`) | Read monitors, TLS certificates, status pages, and heartbeats; send push heartbeats | API key (`apiKey`), password (`user`, `password`), or no sign-in (`none`) | `push.send` (write) | Poll: `monitor.down`, `monitor.up` | Yes: Monitors, Down, Certificates |
| MLflow (`mlflow`) | Search and read experiments, runs, models, and versions; create experiments and runs; log metrics and parameters | No sign-in (`none`), access token (`token`), or password (`user`, `password`) | `experiments.create` (write), `runs.create` (write), `runs.log-metric` (write), `runs.log-parameter` (write) | Poll: `model-version.created` | Yes: Experiments, Models, Model versions |
| Ollama (`ollama`) | List installed and running models; inspect models; run chat and embeddings; pull or delete models | No sign-in (`none`) or access token (`token`) | `models.pull` (write), `models.delete` (delete) | None | Yes: Installed models, Running |
| OpenAI-compatible server (`openai-compatible`) | List and inspect models; run chat completions, text completions, and embeddings on a local server | No sign-in (`none`) or access token (`token`) | None (read-only) | None | Yes: Models |
| Google Colab (`colab`) | Read the compute unit balance, list runtimes, start a CPU, GPU, or TPU runtime, run code on it, and stop it, with Google's official `google-colab-cli` | The person signs in on Google's page and pastes the code Google shows | `runtimes.start` (write, always asks, names the hardware), `runtimes.run` (write), `runtimes.stop` (write) | None | Yes: Running runtimes, Compute units |
| FreshRSS (`freshrss`) | List subscriptions, unread counts, and entries; update entry state; mark streams read; add or remove subscriptions | User name and API password (`user`, `apiPassword`) | `entries.set-state` (write), `stream.mark-read` (write), `subscriptions.add` (write), `subscriptions.remove` (delete) | Poll: `entry.published` | Yes: Unread (row action `entries.set-state`), Starred, Feeds |
| Miniflux (`miniflux`) | List feeds, categories, and entries; read entries; set status; toggle bookmarks; add, refresh, or delete feeds | Access token (`token`) or password (`user`, `password`) | `entries.set-status` (write), `entries.toggle-bookmark` (write), `feeds.create` (write), `feeds.refresh` (write), `feeds.delete` (delete) | Poll + webhook: `entry.created`, `entry.saved` (webhook only) | Yes: Unread, Starred, Feeds (scope: Feeds) |
| Matrix (`matrix`) | List and read rooms; read recent and historical messages; send or redact messages; create, join, or leave rooms | Access token (`token`) | `messages.send` (send), `messages.redact` (delete), `rooms.create` (write), `rooms.join` (write), `rooms.leave` (write) | Poll: `message.received` | Yes: Recent messages, Rooms (scope: Rooms) |
| QQ (`qq`) | List guilds, friends, group members, and history; an official bot receives messages while it is watched and keeps no older history; send text, Markdown, and files; recall within 2 minutes | QQ official bot (`bot`: AppID, AppSecret), local QQ capture (`local-qq`), or OneBot v11 bridge (`onebot`, NapCat/LLOneBot/Lagrange) | `messages.send`, `messages.media`, `messages.reply`, `messages.group` (send), `messages.recall` (delete) | Poll (bot gateway) + webhook (HMAC, OneBot): `message.received`, `directory.updated` | Yes: QQ groups, QQ friends, Recent conversations (Windows) or Connected account |
| WeChat (`wechat`) | Read conversations, groups, friends, members, all message types, Moments, labels, and recalled messages, decrypt media, and send text, files, forwards, pats, recalls, Moments interactions, or contact remarks via embedded `wechatauto-replica` (within 200 sends/day per connection and 1 text every 3 seconds per group) | Local WeChat (`wechatauto`, auto-detect) | `messages.send`, `messages.media`, `messages.forward`, `messages.pat` (send); `messages.recall` (delete); `moments.interact`, `contacts.remark` (write) | Real-time WAL listener + poll: `message.received`, `message.recalled`, `directory.updated` | Yes: Conversations, Groups, Friends |
| WeCom (`wecom`) | List company directory members, Customer Service accounts, group details, and multi-type KF messages; send to one member, appchat group, or group robot | CorpID + App Secret + AgentId (`app`), Group Robot (`webhook-bot`), or direct token (`token`) | `messages.send`, `messages.group` (send) | Poll + webhook: `message.received`, `directory.updated` | Yes: Members, Channels, Connected account |
| Telegram (`telegram`) | Discover active chats, list group administrators, read all message types via `getUpdates`, and send messages | BotFather token (`token`) | `messages.send` (send) | Poll + webhook: `message.received` | Yes: Active chats, Connected account |
| DingTalk (`dingtalk`) | Receive multi-type robot callbacks and send 1:1, group, or custom webhook robot messages | Internal AppKey, AppSecret and RobotCode (`robot`), or Group Webhook (`webhook-bot`) | `messages.send`, `messages.group` (send) | Webhook: `message.received` | Yes: Connected account |
| Slack (`slack`), Discord (`discord`), Feishu (`feishu`), Microsoft Teams (`teams`) | List conversations and contacts/members, read all rich message types (attachments, embeds, cards, files, posts), and send by chat ID or webhook bot | Slack/Discord bot token, Feishu App ID & Secret (`app`), Group Bot (`webhook-bot`) or user token, or Teams Graph token | `messages.send` (send) | Multi-chat poll (`watch: *` or automatic on Feishu `app`) + webhook: `message.received`, `directory.updated` | Yes: Conversations, Contacts, Connected account |
| Mattermost (`mattermost`) | List teams and channels; read and search posts and threads; send, edit, or delete posts; add reactions | Access token (`token`) | `posts.send` (send), `posts.edit` (send), `posts.delete` (delete), `reactions.add` (send) | Poll + webhook: `post.created` | Yes: Recent messages, Channels, Teams (scope: Channels) |
| ntfy (`ntfy`) | Poll topic messages; check server health and account quota; publish, clear, or delete notifications | Access token (`token`), password (`user`, `password`), or no sign-in (`none`) | `messages.publish` (send), `messages.clear` (write), `messages.delete` (delete) | None | Yes: Account, Server health |
| Zulip (`zulip`) | List channels, topics, and messages; send channel or direct messages; edit or delete messages; add reactions | Email and API key (`email`, `apiKey`) | `messages.send-channel` (send), `messages.send-direct` (send), `messages.edit` (send), `messages.delete` (delete), `reactions.add` (send) | Poll + webhook: `message.received` | Yes: Unread, Mentions, Channels (scope: Channels) |
| Calendar (CalDAV) (`calendar`) | List calendars; list upcoming or range events; read, create, update, and delete events | User name and password (`user`, `password`) | `events.create` (write), `events.update` (write), `events.delete` (delete) | Poll: `event.changed`, `event.removed` | Yes: Today, Upcoming, Calendars (scope: Calendars) |
| Contacts (CardDAV) (`contacts`) | List address books; search, read, create, update, and delete contacts | User name and password (`user`, `password`) | `contacts.create` (write), `contacts.update` (write), `contacts.delete` (delete) | None | Yes: Contacts, Address books (scope: Address books) |
| Mail (IMAP / SMTP) (`mail`) | List mailboxes; search and read messages over IMAP; create drafts; send email over SMTP | IMAP and SMTP hosts, optional ports and TLS flag, user name, app password (`imapHost`, `imapPort`, `smtpHost`, `smtpPort`, `user`, `password`, `tls`) | `drafts.create` (write), `messages.send` (send) | Poll: `message.received` | Yes: Unread, Inbox, Folders (scope: Folders) |
| Paperless-ngx (`paperless`) | Search and read OCR documents; list tags and correspondents; update documents; add notes; delete documents; create tags | Access token (`token`) | `documents.update` (write), `documents.note` (write), `documents.delete` (delete), `tags.create` (write) | Poll: `document.added` | Yes: Recent documents, Correspondents, Tags |
| BookStack (`bookstack`) | List and read books and pages; search wiki content; create, update, and delete pages | API token ID and secret (`tokenId`, `tokenSecret`) | `pages.create` (write), `pages.update` (write), `pages.delete` (delete) | None | Yes: Recent pages, Books (scope: Books) |
| Joplin (`joplin`) | List notebooks, notes, and tags; search and read notes; create, update, or delete notes; create notebooks | Authorization token (`token`) | `notes.create` (write), `notes.update` (write), `folders.create` (write), `notes.delete` (delete) | Poll: `note.changed` | Yes: Notes, To-dos (row action `notes.update`), Notebooks (scope: Notebooks) |

### Connect by task

| Task | Setup and access |
| --- | --- |
| Projects and documents | Projects and deadlines [EN](projects.md) · [中文](projects.zh.md) · Notion, Logseq and SiYuan [EN](knowledge.md) · [中文](knowledge.zh.md) · Google and Microsoft apps [EN](office.md) · [中文](office.zh.md) |
| Models and compute | Models, datasets and image queues [EN](ai.md) · [中文](ai.zh.md) · Workloads and controlled dispatch [EN](compute.md) · [中文](compute.zh.md) |
| Messages and workflows | Chats, communities and notifications [EN](more-messaging.md) · [中文](more-messaging.zh.md) · Inspect workflows [EN](workflow.md) · [中文](workflow.zh.md) |
| Media and data | Images and 3D models [EN](media-search.md) · [中文](media-search.zh.md) · Extensions and open collections [EN](registry-search.md) · [中文](registry-search.zh.md) · Public and economic data [EN](public-data.md) · [中文](public-data.zh.md) |
| Messaging and mail | Signal, iMessage, RCS, WPS and Tencent Meeting [EN](account-communications.md) · [中文](account-communications.zh.md) · Bridged rooms, JMAP and Apprise [EN](open-messaging.md) · [中文](open-messaging.zh.md) |
| Meetings and delivery | Room and call status [EN](meetings.md) · [中文](meetings.zh.md) · Web Push and WebSub [EN](push-services.md) · [中文](push-services.zh.md) |
| Data and notices | Statistics, policies and legislation [EN](public-statistics.md) · [中文](public-statistics.zh.md) · Filings, job listings and transport [EN](disclosures.md) · [中文](disclosures.zh.md) |
| Local models and experiments | Inference servers [EN](local-inference.md) · [中文](local-inference.zh.md) · Runs and agents [EN](experiment-services.md) · [中文](experiment-services.zh.md) · Encyclopedia and papers [EN](research-index.md) · [中文](research-index.zh.md) |
| Research and publishing | Inference and experiments [EN](model-tools.md) · [中文](model-tools.zh.md) · Lab news and conference papers [EN](research-news.md) · [中文](research-news.zh.md) · News and media search [EN](media-news.md) · [中文](media-news.zh.md) |
| Home and devices | Household services [EN](life.md) · [中文](life.zh.md) · Read device inventories from [NetBird](https://docs.netbird.io/api/resources/peers), [Tailscale](https://tailscale.com/api) and [Headscale](https://headscale.net/stable/ref/remote-cli/) |
| Files and notes | Inspect devices and folders in [Syncthing](https://docs.syncthing.net/dev/rest.html). Browse configured [rclone](https://rclone.org/rc/) remotes. Use [Obsidian Local REST API](https://github.com/coddingtonbear/obsidian-local-rest-api) to read notes, extract wiki links and append Markdown |
| Subscriptions | Choose a public RSS, Atom or JSON Feed from RSSHub or a publisher. Enter its origin and its path separately. The path starts with `/` and may include a query. Keep private links containing credentials out of the form |

When you turn on a watch, the first poll records existing entries. Later polls report new items as `entry.published`. The reader deduplicates by source ID, then by link or title and date. Items removed by the publisher between polls can be missed.

**Pinterest moodboards.** Supply an OAuth access token for an authorized account. The read-only connection uses `boards:read` and `pins:read` for [boards](https://developers.pinterest.com/docs/api/v5/boards-list/) and [saved Pins](https://developers.pinterest.com/docs/api/v5/boards-list_pins/). [Account search](https://developers.pinterest.com/docs/api/v5/search_user_pins-list/) accepts keywords or Pin IDs and may require `boards:read_secret` and `pins:read_secret`. The [v5 specification](https://github.com/pinterest/api-description/blob/main/v5/openapi.yaml) does not expose Lens image search. **Curate boards** uses the live API with `boards:write` and `pins:write`. Approve each [board creation](https://developers.pinterest.com/docs/api/v5/boards-create/) and [Pin save](https://developers.pinterest.com/docs/api/v5/pins-save/) separately. Check visibility and read back with `boards.get` and `boards.pins` before retrying an uncertain result.

**Crossref citation checks.** Connect without an account. `citations.verify` sends only the DOI to the [Crossref Works API](https://www.crossref.org/documentation/retrieve-metadata/rest-api/) and compares `title`, ordered full names in `authors` and journal or book `source` locally. Each check retains both values and the record link. Comparisons ignore case and repeated whitespace. A conflict takes priority over missing evidence. A missing field or record yields `insufficient`. A match concerns metadata only and cannot establish whether the paper supports a claim.

**Individual approvals.** LangGraph can create an assistant on a deployed graph. Flowise can send a question to a trusted deployed chatflow. Listing flows does not run them. Running one may invoke tools and incur upstream charges.

**rclone text reads.** You can limit agents to selected remotes. On an authenticated [RC server with file serving](https://rclone.org/rc/#rc-serve), `files.read` reads one file from a configured remote by name and relative path. It accepts UTF-8 plain text, Markdown, CSV, TSV and JSON up to 16 KiB, returns a SHA-256 digest and rejects a mismatch with an optional supplied digest. It never enables file serving or writes files.

**Links between selected notes.** For Obsidian `notes.read` (`path`) and Logseq or SiYuan `pages.read` (`id`), pass an array with the focus note first. The result includes the focus text, selected sources, links with line numbers and quotes, and backlinks to the focus within this selection. SiYuan uses raw Kramdown. Links are matched locally without opening targets. Short Obsidian names must be unique within the selection. The item limit bounds sources and links. Each source contributes up to 20,000 characters. Check `more` for truncation.

**[GDELT](https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/).** In `articles.search` and `coverage.timeline`, use an English topic and optional `sourceLanguage` and `sourceCountry` filters such as Spanish and Mexico. Set `groupBy` to `language` or `country` for coverage by publication language or publisher country. The default is total coverage.

**[changedetection.io](https://changedetection.io/docs/api_v1/index.html).** Pass one existing `watchId` instead of a title query to `watches.list`. Zero snapshots return `empty`, one sets the `baseline`, and two or more return the latest pair’s timestamps and up to 320 characters of text differences. No recheck runs. Both integrations stop on HTTP 429.

### Google Colab

Orsus runs Google's official command line tool `google-colab-cli` 0.8.1, so Google sees that tool and its own sign-in identity. The first connection downloads a pinned `uv` release, Python 3.12, and the tool with hash-pinned packages into the `colab` folder of the Orsus data directory. The dialog then shows Google's sign-in page; the person signs in, copies the code Google shows, and pastes it back within 10 minutes. The sign-in files are in a folder only the person's account can read, and removing the account stops the runtimes Orsus started and deletes the folder. Starting a runtime always asks and names the hardware. Orsus does not stop a runtime by itself, because the tool cannot tell whether code is running on it; runtimes are listed again after a restart with their running time and a Stop button. Google describes the tool as supporting Linux and macOS only; on Windows, Orsus starts it in UTF-8 mode.

### Addresses, secrets, limits, and paid use

[@moonweaveai/orsus-experimental-integrations](../integrations/README.md) owns server address enforcement, secret storage, operational limits, and paid-use controls for every app registered by this package.

**Addresses.** For `self-hosted` and `fixed` apps, the integrations service requires `http:` or `https:`, strips embedded credentials, queries, fragments, and trailing slashes, keeps every `AppHttp` call under the connection's base URL, and rejects malformed hosts, cloud metadata hostnames, and link-local or cloud-metadata IP ranges before and after DNS lookup. For `fields` apps (`mail` and `postgresql`), the app formats a password-free display address, does not use `context.http`, checks typed hosts with `assertServerHost`, and allows disabling TLS only for localhost.

**Secrets.** Values of fields marked `kind: 'secret'` stay in `ctx.credentials` under `integrations/<connection>` and never appear in connection rows or logs. HTTP apps inject credentials immediately before each request via `AuthMethod.authorize`; `s3`, `mail`, and `postgresql` read stored values for one call via `context.secret(key)`. Returned data, URLs, errors, previews, and receipts are scrubbed by the integrations service.

**Limits.** Request timeouts, response size limits, read retries, `maxItems` caps, result and approval character bounds, receipt retention, and delivery de-duplication all come from the integrations service configuration ([details](../integrations/README.md#use-this-package)). Direct-protocol apps also bound their own sockets and queries: `mail` caps connect, socket, and operation timeouts and limits message reads to 4 MiB; `postgresql` executes every query inside a `READ ONLY` transaction with `statement_timeout` (10 s default, 30 s ceiling) and a wrapping row cap.

**Edits and listings.** `events.update` and `contacts.update` rewrite only the named properties of the stored iCalendar or vCard text, so recurrence, alarms, time zones, attendee replies, photos, and addresses stay. A time change of a recurring event applies to the whole series and is refused when it would break excluded dates, changed occurrences, or the repeat rule. Event listings carry one row per occurrence, with `recurrence: 'not-computed'` when the server does not expand a rule this package cannot compute, and `status` when an event or a single occurrence is `cancelled` or `tentative`. The GitLab poll reads new issues and merge requests of all authors in up to 20 member projects per round, the longest unchecked first.

**Costs.** The default `freeOnly` setting blocks apps marked `metered`, including Nomad with job dispatch. Providers’ plans, quotas and terms still apply to accounts you connect.

<a id="understand-the-implementation"></a>
## Understand the implementation

**Registration.** [src/index.ts](src/index.ts) declares `inject = ['integrations']` and registers every entry in [src/apps.ts](src/apps.ts) through `ctx.effect(() => ctx.integrations.registerApp(app), ...)` so disposing the plugin unregisters every app while leaving stored connections intact.

**Shared protocol modules.** Shared logic lives outside individual app files: [src/apps/gitea-family.ts](src/apps/gitea-family.ts) backs Forgejo and Gitea, [src/protocols/webdav.ts](src/protocols/webdav.ts) backs WebDAV and Nextcloud, [src/protocols/dav.ts](src/protocols/dav.ts) and [src/protocols/ical.ts](src/protocols/ical.ts) back Calendar and Contacts, and [src/locales.ts](src/locales.ts) holds bilingual app error messages.

**Adding an app.** Each app adds four pieces:

1. **Definition file** — create `src/apps/<id>.ts` using `defineApp` and `operation` from `@moonweaveai/orsus-experimental-integrations/define` with `id`, `name`, bilingual `summary` and `examples`, `family`, `cost`, `server`, `auth`, `operations` (Zod `input`, explicit `effect`, and `preview` on every non-read operation), optional `events` (`triggers`, `poll`, and/or `webhook`), `tested`, and read-only `check`; then append it to `apps` in [src/apps.ts](src/apps.ts).
2. **Presentation** — add `presentation` on the definition with a `#rrggbb` `accent`, one to three live `views` backed by read operations that accept fixed default input (with optional `write` row actions), a `results` form for every `read` operation, a `drafts` form for every `send` operation, and an optional `scope` read operation and input parameter name.
3. **Tests** — add `tests/<id>.spec.ts` exercising sign-in, refusals, reads, writes and previews, pagination, error mapping, presentation rows, and polling or webhooks against a local protocol test server (`tests/support/app-server.ts` or `tests/support/mail-server.ts`); [tests/definitions.spec.ts](tests/definitions.spec.ts) automatically validates every entry in `apps`, and optional live-server checks go under `tests/real/`.
4. **Catalogue entry** — add or update the matching product record in [catalogue.json](../integrations/catalogue.json) with `"app": "<id>"` so the Plugins page links the reviewed catalogue entry to the registered app.

<a id="model-experience"></a>
## Model Experience

### Registered operations and inputs

#### What the model sees

This package registers no tools or system prompt text of its own; when a model calls `connector_find`, `@moonweaveai/orsus-experimental-integrations` returns matching operation ids, English `description` text, JSON input descriptions derived from each operation's Zod `input`, and approval requirements from the definitions registered here for accounts the Session may use.

#### Token effect

Loading this package adds zero tokens to the base request prefix; each `connector_find` response includes only matched operations up to `findOperations` and `resultChars` in `@moonweaveai/orsus-experimental-integrations`.

#### KV Cache effect

Appending `connector_find` results after earlier turns preserves the request prefix; loading this package does not change tool definitions or invalidate prior prompt prefixes.

### Operation outputs and approval previews

#### What the model sees

When a model calls `connector_call`, the selected app's `run` function returns compact JSON `data`, an optional `url`, and an optional `more` flag (clipped inside the app and bounded by `resultChars` in `@moonweaveai/orsus-experimental-integrations`), all labelled untrusted; each non-read operation also produces a plain-text `preview` shown to the approving member rather than injected into a system prompt.

#### Token effect

Each `connector_call` appends its arguments and one result whose size depends on returned rows and per-app text clipping, bounded by `resultChars` in `@moonweaveai/orsus-experimental-integrations`.

#### KV Cache effect

Each `connector_call` appends after earlier conversation history without modifying tool descriptions or invalidating earlier cached prefixes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **QQ on Windows.** Local QQ connections prefer an authorized message source or OneBot v11 bridge. If only one local account is identifiable and a full reader is unavailable, the connection can read Windows chat notifications. Notifications may be missing, truncated or combined. Previews group by title, use arrival time, carry `previewOnly`, omit original attachments and emit only `preview.updated`. An empty source shows a waiting state. Each connection retains up to 500 previews in memory until disconnect. Delivered events follow the integrations retention rules. File changes only prompt a read. `desktopRefreshMs` coalesces changes over 1,500 ms by default.
- **WeChat on Windows.** WeChat runs exclusively through the embedded `wechatauto-replica` Python runtime against a running Windows WeChat 4.x (`4.1.12+`) client. Non-Windows hosts report an explicit unsupported-platform message.
- **Local acceptance.** Set `ORSUS_TEST_DESKTOP_CHATS=1` on Windows to run the [desktop check](tests/real/windows-chat.e2e.ts). Each account must return a chat message from the current local day. Notification previews do not count. Only `ORSUS_TEST_DESKTOP_PRINT=1` prints the sample text.
- **Chat accounts.** Routine tests use simulated services. Official APIs require a [QQ bot](https://bot.q.qq.com/wiki/develop/api-v2/). Send permissions and delivery require separate checks. Polling starts at the latest page and can miss bursts larger than a page. [Channels](../channels/README.md) handles signed callbacks separately.
- **Account coverage.** Local HTTP servers and recorded responses exercise the adapters. Check consent, available scopes and service versions on each connection before relying on it.
- **Unchecked live callback and transport paths** — inbound webhooks (`events.webhook`) were checked only against recorded payloads in unit tests; `mail` and `postgresql` live checks ran over plaintext local connections while TLS verification and non-localhost refusal were checked in unit tests; `freshrss` live feed subscription and article polling were blocked by FreshRSS's SSRF guard on the local test server.
- **OAuth sign-in.** Google and Microsoft apps require a registered client and a working callback. A new grant creates a separate connection when the account identity cannot be verified.
- **Device access.** Inventory connections show what the management API reports. Configure SSH separately for a remote terminal.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
