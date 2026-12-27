# Project and knowledge connections

English | [中文](projects.zh.md)

These five read-only connections use the account's visibility on a fixed vendor API host. Add a connection, complete its account check, then open the overview to find IDs for follow-up requests. Limit agent access to selected boards, projects, pages or workspaces in the connection settings. Use the credential fields only for sign-in. Credentials do not belong in task instructions.

| Service | Sign in | Follow work |
| --- | --- | --- |
| [Trello](https://developer.atlassian.com/cloud/trello/guides/rest-api/authorization/) | Power-Up API key and read-enabled member token | Use `boards.list`, then `cards.list` with a board ID to see open cards, list IDs, deadlines and completion. |
| [Jira Cloud](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/) | Atlassian email, cloud ID and scoped API token for user, project and issue reads | Use `projects.list` for IDs. Call `issues.search` with the numeric project ID as `project`. Set `unresolved` to true to limit results to unresolved issues. Results are sorted by due date. |
| [Confluence Cloud](https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/) | Atlassian email, cloud ID and scoped API token for current user and page reads | Filter `pages.list` by title or space ID. Use `pages.read` to read storage markup for a page ID, clipped to 20,000 characters. |
| [Todoist](https://developer.todoist.com/api/v1/) | Personal API token from Integrations in Settings | Use `projects.list` and `tasks.list` to see active tasks, scheduled dates and hard deadlines separately. |
| [ClickUp](https://developer.clickup.com/reference/getfilteredteamtasks) | Personal token from Apps in Settings | Use `workspaces.list` then `tasks.list` with the workspace ID for task statuses and UTC deadlines. |

For [Atlassian scoped tokens](https://support.atlassian.com/atlassian-account/docs/manage-api-tokens-for-your-atlassian-account/), find the site's cloud ID at its `/_edge/tenant_info` path. Orsus uses that identifier with the Atlassian API gateway. Each connection checks the current user before saving.

Lists respect the Host item limit. Jira project listings accept `startAt`, Jira issue results include the next `nextPageToken`, and Todoist rows include the next `cursor`. ClickUp task pages start at zero. When a provider page exceeds the Host limit, only the leading rows appear.

These connections do not modify projects, subscribe to updates or create reminders. The package tests use local HTTP responses and synthetic credentials.
