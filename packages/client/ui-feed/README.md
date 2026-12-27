---
description: "Browse feed sources, connect accounts, and read or search collected items."
kind: "package-reference"
---

# Feed

English | [中文](README.zh.md)

<a id="summary"></a>
## Summary

The Feed panel lists sources and the current status of each flow. Choose a source and flow to read, or search saved items across sources. Some platforms also support live search. The reader distinguishes full text, a saved summary, an excerpt from a public article, and unavailable item text.

<a id="table-of-contents"></a>
## Table of Contents

- [Use the Feed panel](#use-the-feed-panel)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-the-feed-panel"></a>
## Use the Feed panel

Open **Plugins** and choose **Feed**. **Public access** filters the catalog to sources with a public stream. A platform can also offer streams that require sign-in.

Choose **Subscribe to news & RSS** to browse official feeds by topic. Filter by name or domain and review the publisher’s address. Topics include standards, investor news and international mail. You can also enter an HTTPS RSS or Atom address. **Subscribe & read** checks that the reader can load the address before saving a subscription. Choose a saved subscription to see its collection status or stop collecting.

Filter the source catalog by name, category or connection status, then open a source’s **Read**, **Search**, **Collection schedule** or **Details** panel. Browser-session status and verified-account status are separate; browser checks apply to the selected flow and resource.

Enter the requested resource when a flow needs one. A flow with a fixed default can be read with the resource field empty. When the panel offers views, choose a view to read or collect it separately. For unavailable flows, the panel shows the known prerequisite or reason.

For Etsy shop listings and Trustpilot business reviews, enter a public platform URL in Desktop. A configured publisher seat also accepts its licensed numeric shop ID or business unit ID for immediate viewing.

When Feed offers account authorization, open the platform's authorization page and sign in there. Feed checks the authorization automatically while the attempt is open. For Mastodon, enter the instance URL to start. In Desktop, **Sign in with browser** opens a persistent session for the platform or the selected instance. **Log out** clears that session. When a public read asks for site verification, **Verify in browser** opens the verification window for that read.

For sources with separate sign-in pages, select the flow before signing in. Feed verifies that flow’s own session and keeps other flows’ sessions separate.

For Maimai’s native Recommended and Following feeds, select the flow, enter your phone number and request an SMS code. Complete any image or interactive Yidun verification, then enter the SMS code. Only successful account verification connects the native feeds. Registration or additional account checks must be completed in the official Maimai app. Cancelling or failing a reconnect preserves the previous account. The native grant is independent of browser and issuer sessions; disconnect it to hide its retained private items.

For Yangshipin’s Following feed, request an SMS code for a mainland China phone number and complete any official interactive verification. Successful native account verification enables the first followed-channel page. Collected cards provide summaries; saved search and reading use those retained summaries.

BeReal sign-in is available in Desktop for existing accounts only; plain Web cannot host its isolated verification flow. If BeReal reports pending identity verification, complete it in the official app before trying again. Feed does not automatically register accounts or publish posts.

For Douban FM’s private queue, followed updates and saved songs, select **Sign in** and complete the official Douban authorization window. Cancelling a reconnect preserves the previous account. Followed updates contain the native current page of posts and attachment summaries; queue and saved-song feeds contain song metadata. These feeds do not provide audio playback.

For Lizhi FM subscription updates, enter the country calling code, registered phone number and account password. Feed uses the password for that sign-in and saves only the verified native session. It does not register an unregistered phone number.

On macOS, Apple News followed-channel caches, direct channel caches, Saved Stories and cached editorial lists require independent local consent. Enter an official Apple News channel share URL for either channel-cache flow. For followed-channel caches, you must currently follow that channel in News. News must already have cached the channel; open it there to refresh the cache. This reads available story summaries without connecting an Apple cloud account.

Legacy saved usernames and passwords appear as unverified credentials with a removal action. They do not indicate a signed-in account or unlock private feeds. Use the platform’s browser sign-in or authorization option; supported mailbox connections verify the supplied app password.

For a mailbox connection, select the source and enter the mailbox address and an app password or client authorization code from that provider. Follow the instructions next to the fields. If the flow asks for a sender, enter their email address before reading. For flows that also support browser sign-in, Feed can read through a saved browser session when the mailbox connection is unavailable. Use **Search saved items** to find collected mail. **Disconnect** removes the saved connection for that mailbox provider.

To collect received WeChat subscription articles, select **微信公众号订阅** and its F2 flow, find local accounts and authorize the chosen account. Feed can enable its bundled Messages provider when needed. This uses existing supported authorization; a WeChat sign-in alone does not supply missing credentials. A saved source configuration is connected only when its native reader confirms the selected account. Other configured captures remain enabled.

For cached editorial lists, F1 reads editorial Top Stories and F4 reads the configured Trending reference. Select the view and allow local reading. Summaries show local cache file times; cached configuration does not establish News’s active region. Multiple eligible configurations keep these reads unavailable. Open News to refresh its caches before checking again.

**Automatically collect** saves the selected flow and resource when the collector supports background refresh. The panel shows the latest attempt and saved snapshot. **Stop collecting** removes the subscription.

**Search saved items** queries collected snapshots. **Search this platform** sends the query to the selected provider when a native search adapter is available. For an instance-based flow, enter its site URL in the flow resource field and the keywords in the search field. **Read item** opens the available text and labels excerpts from public articles, while its HTTP or HTTPS source link opens in a new tab.

**Search public web pages** searches indexed pages for the selected source. Some sources ask for a public HTTPS site without a page path. Its results are separate from platform search and saved items.

## Model Experience

None, as this plugin displays feed data to a person and does not add model-visible inputs or tools.

#### KV Cache effect

None. This plugin does not assemble or send model requests.

## Known Limitations and Deferred Work

- The panel can read only the flows with bundled adapters. A saved browser session still requires acceptance by the platform, which may ask the user to sign in again.
- Saved search covers retained snapshots. Item text depends on the available snapshot and source adapter.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
