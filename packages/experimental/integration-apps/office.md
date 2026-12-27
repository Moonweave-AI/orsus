# Google Workspace and Microsoft 365 connections

English | [中文](office.zh.md)

Connect each product separately in Plugins. Register the Orsus callback URL in your own OAuth application. Google uses a client ID and secret. Microsoft uses a public client ID with delegated permissions and requests `offline_access` in addition to the scopes in the table. The account holder authorizes the request in the provider’s sign-in page. An administrator may need to approve the requested scopes. The built-in connection rules govern access and approvals.

Gmail checks the authorized mailbox address. For other apps, each new sign-in creates a separate connection and does not inherit existing rules. Give each connection a distinct label, particularly when several accounts use the same service.

| App | Read view | Change | OAuth scopes |
| --- | --- | --- | --- |
| [Gmail](https://developers.google.com/workspace/gmail/api/guides/sending) | Inbox IDs, message headers and snippets | Send a plain-text message to one address | gmail.readonly, gmail.send |
| [Google Calendar](https://developers.google.com/workspace/calendar/api/v3/reference/events/list) | Upcoming primary calendar events | Create an event without attendees | calendar.events |
| [Google Docs](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/batchUpdate) | First-tab paragraphs | Append text | documents |
| [Google Sheets](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/update) | A1 range, default A1:Z50 | Write literal cells with RAW input | spreadsheets |
| [Google Slides](https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/batchUpdate) | Slide IDs and text shapes | Replace all case-sensitive matches | presentations |
| [Google Tasks](https://developers.google.com/workspace/tasks/reference/rest/v1/tasks/insert) | Task lists | Add a task to a list | tasks |
| [Outlook](https://learn.microsoft.com/graph/api/user-sendmail) | Inbox previews | Send a plain-text message to one address | Mail.Read, Mail.Send |
| [OneDrive](https://learn.microsoft.com/graph/api/driveitem-list-children) | Root or folder contents | Create a root folder, failing on conflict | Files.ReadWrite |
| [OneNote](https://learn.microsoft.com/graph/api/onenote-post-pages) | Page titles and modification dates | Create a page in the default section | Notes.ReadWrite |
| [Microsoft To Do](https://learn.microsoft.com/graph/api/todotasklist-post-tasks) | Task lists | Add a task to a list | Tasks.ReadWrite |
| [SharePoint](https://learn.microsoft.com/graph/api/site-search) | Site search and site lists | Read only | Sites.Read.All |

Google scopes use the prefix `https://www.googleapis.com/auth/`. For Docs, Sheets and Slides, enter the file ID between `/d/` and the next slash in the file URL. Each connection targets one file. The OAuth grant itself may cover other files, so restrict the signed-in account as appropriate. The service checks access with a read before saving the connection.

For paginated lists, results cover the first provider page within the connection’s item limit. Outlook acceptance means that Microsoft queued the request. Delivery can still fail. The HTTP fixtures exercise request formats and responses without contacting a live account.
