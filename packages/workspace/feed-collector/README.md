---
description: "Read public and connected feeds, search retained snapshots or a supported platform, and open item content."
kind: "package-reference"
---
# @moonweaveai/orsus-feed-collector

English | [中文](README.zh.md)

## Summary

Browse the source catalog, collect available streams, and search their retained items. Search a platform directly when it offers a native search adapter. Open a search result to read the provider-supplied body or summary. Web and Desktop include public routes, and some sources can read a connected account.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Open Feed in Web or Desktop and select a source and flow. The catalog lists candidate flows alongside their availability. `available` identifies registered Host reads, including flows that require a resource from `inputFlows`. The catalog identifies owner-only publisher views in `ephemeralFlows`. `accountFlows` identifies Host reads that require the owner to connect a provider. Desktop can additionally advertise reads backed by its browser or bundled local adapter. Search and detail support are advertised independently of feed availability. Selecting a saved subscription keeps its original source, flow and resource while catalogs load or a reader is unavailable. Stop collecting acts on that saved subscription. For sources with separate sign-in pages, Feed opens and verifies the selected flow’s official page; a session verified for another flow does not mark the current flow as signed in.

When a source offers **Search public web pages**, the Host sends the entered terms and the source’s public site scope to SearXNG, which Desktop bundles. The `publicWebEngines` setting selects upstream engines for these queries and defaults to Yahoo. Independent-site sources require an explicit public HTTPS origin; hosted blogs and published Notion Sites accept their platform’s public site addresses. Search results remain separate from collected and native items and exclude links outside the selected site or named subsection. Opening a result can show a verified public article excerpt or a labeled web index snippet. It never uses a platform session. An unavailable index does not mean there were no matches.

SSRN offers **Search the Crossref index**. This searches titles in the records SSRN deposited with Crossref. Opening a matching paper shows its deposited abstract when Crossref has one. The catalog advertises this separately as `indexSearch` and `indexRead`. The model tools use `mode: 'index'` and mark Crossref results with `origin: 'crossref'`.

For RSS / Atom, JSON Feed, and podcast sources, enter a public HTTPS feed URL in the Feed panel. The RSS / Atom reader requests XML. When a publisher labels XML as HTML, the reader requires an XML declaration and an RSS or Atom root before validating the feed. Truncated responses, malformed XML and documents with DTD or entity declarations are rejected. Other resource-selected sources accept a repository, channel, site, or account. GitHub accepts `owner/repo` or a repository URL, YouTube accepts a `UC…` channel ID or channel URL, and Bluesky F5 accepts a handle. Bluesky F3 accepts a custom feed URL or its generator AT URI. Nostr F2 accepts a public hex key or `npub` and reads the notes in that profile’s Following feed. Fantia accepts the numeric fanclub ID and reads its public posts. MyAnimeList defaults to the anime score ranking. Enter `https://myanimelist.net/topmanga.php` for the manga score ranking. Discourse, WordPress, Ghost, and Mastodon accept an HTTPS site URL. Lemmy accepts a community page URL. PeerTube accepts a channel page URL. Substack, Tumblr, and Medium accept a publisher or publication slug on their hosted domains. Douban F5 takes the account segment from the author’s public profile URL and returns that author’s public reviews. For a caller-selected host, the Host validates all DNS answers, pins the connection to those addresses, and follows only same-origin redirects. The YouTube source reads channel videos through its bundled client; the YouTube频道Atom source reads the official Atom feed. Both use the fixed YouTube origin and reject redirects. Channel video items omit publication dates when the provider only supplies relative dates. The defaults allow four concurrent reads of entered URLs and three redirect hops. A manual read retains the latest successful snapshot in memory for search and detail until replacement, eviction, or shutdown. YouTube频道Atom also supports public video search and matching video descriptions; retained Atom video identifiers must agree with the selected video. A description is not a spoken transcript.

For F5 on Tencent Video, enter the creator ID from `/s/videoplus/{id}/2` to read public short videos or the series ID from `/x/cover/{id}.html` to read numbered episodes. For iQiyi, enter the creator ID from `/creator/{id}`. For Toutiao, connect your account and enter the public profile token from `/c/user/token/{token}/`. For WeChat Channels, connect an authorized publisher account and enter the Video Channels ID shown in its publisher profile to read its public video posts. Native keyword search covers the selected publisher's public video posts and retains their captions in the same account scope.

Xiaohongshu F2 reads recent notes from the connected account’s paginated mutual follows in Web chat. The mobile Following timeline and one-way follows remain outside this view. Zhihu F6 reads up to ten recent history entries and up to six saved items from each of the first three collections of the connected account.

Jike F4 requires a topic’s 24-character hexadecimal ID or exact `https://web.okjike.com/topic/<id>` URL. Sign in to Jike to read that selected topic’s native 热门 tab in provider order.

Baijiahao F1 in Desktop reads public Baijiahao articles from the first recommendation page on Baidu's mobile website. The feed preserves Baidu's recommendation order and opens each article on Baijiahao. Collection and search keep links with a single article ID.

Baijiahao F2 reads the connected Baidu reader's full following roster and checks the first page of recent articles from each followed Baijiahao creator. It returns published articles in reverse publication order and checks that the same reader account is still active before retaining the result.

Bilibili F6 defaults to **Favorites**. It reads the first three pages from each of the connected account's own favorite folders and orders available videos by when they were saved. Select **History** to read recent viewed videos or subscribe to that view separately. Retained favorites, history and search entries with an AV or BV ID can show the matching video’s public description as a summary, without a transcript. Ximalaya F6 also defaults to **Favorites**; select **History** for the website’s listening history of sounds. The history excludes radio and live channels and is limited to the records returned by the website.

For Tripadvisor’s Travelers’ Choice ranking, enter `2025/beaches`, `2026/beaches`, or `2026/hotels`. The feed preserves the official world top ten and labels the award year, category, and rank.

For Kaskus, enter the numeric community ID to read up to 20 public threads or the numeric profile ID to read up to five original threads from that author. Platform search covers public threads across communities. In Desktop, connect a Kaskus account to read up to two pages from its Followed Hot Thread tab.

For Daum News rankings, leave the selector blank to see the five articles in Daum’s site-wide Most Viewed News list. Enter a publisher’s numeric channel ID to see up to five articles from that publisher with their rank and view count.

Naver News updates come from Naver’s all-section breaking news list in its published order. To collect one journalist’s recent articles, enter their `https://media.naver.com/journalist/…` profile URL.

For Mobile01 author updates, enter a numeric member ID or the member’s `https://www.mobile01.com/userinfo.php?id=…` URL. The reader keeps original topics from the public published-article tab.

In Desktop, connect your Dcard account to read up to two pages of posts from its Following feed. Enter a board alias such as `pet` to read its latest posts, or a creator handle such as `@pudon` or its public profile URL to read posts on that creator’s wall. Dcard’s popular feed uses the site-wide list.

In Desktop, enter a Levels.fyi public community channel URL or `7l0YJw/layoffs` to read that channel’s discussions. Enter a company slug such as `google` to collect up to two pages from its unfiltered job board. Enter `google/software engineer` to use the publisher’s keyword search for that company.

For LinkedIn Jobs, the Desktop F6 default reads Saved jobs from the selected tracker panel when the provider displays tabs. Select **History** to read the first page of the connected account’s Applied and Archived stages and any visible In progress and Interview stages. This is the tracker’s current state.

Connect a Wellfound account in Desktop to collect the first page of jobs matching each alert-enabled saved search. The feed keeps one copy of each posting. Alert delivery remains in Wellfound email.

For Glassdoor F3, enter a public Bowl URL such as `https://www.glassdoor.com/Community/technology`. When Glassdoor allows the public request, the feed retains the text of up to 20 recent posts from that Bowl for search and reading.

Indeed F1 reads delivered Recommended Jobs for You messages. Indeed F2 and Glassdoor F2 read delivered job-alert messages. These flows use separate Gmail browser sign-in. The reader checks the current mailbox, exact publisher sender and Gmail’s original-message verification, then retains readable message text. These flows do not read the platform’s alert settings or followed-company roster.

Indeed F5 accepts an exact `https://www.indeed.com/cmp/<company>` URL and reads its first three native openings, checking each opening’s company attribution; browser verification may be required.

AngelList Venture F2 uses normal Desktop sign-in by an approved investor and checks the current self-viewer and investment-account memberships. It reads the first twenty posts actually received from syndicate leads or fund managers. A nonempty native body is retained as full HTML; attachment-only posts retain metadata without downloads. This view is not the full opportunity feed or a popularity chart.

For Upwork F5, connect your account in Desktop and enter the ID or URL of a job from the client you want to follow. The reader uses the publisher’s other open jobs section on that posting. Desktop also supports native keyword search and reading an exact job description from the connected account.

Meetup F4 reads the first native Popular events nearby selection, retaining provider order; event detail is a summary. Upwork F4 reads the publisher’s 2026 annual US in-demand skills boards, grouped by category. These lists do not rank individual jobs or global event attendance.

Indeed F4 reads openings grouped by hiring demand on Indeed Explorer. Enter an official U.S. Explorer city and occupation URL for jobs that do not require a degree, or leave it blank for the default Maryland software engineering page. YC’s F4 shows postings from employers in its active-hiring cohort. Desktop keyword search for YC returns canonical postings that match results from the first four companies in the provider’s response.

LinkedIn Jobs F4 lists the related open-job boards from LinkedIn News’s U.S. 2026 Jobs on the Rise report. Remote OK F4 shows the publisher’s most-hired remote job categories, and Desktop supports tag search and full posting descriptions. Enter `popular-categories` in Himalayas Jobs F4 to read remote work categories in order of published posting counts.

Himalayas Jobs F1 requires a public `https://himalayas.app/companies/<company>/jobs/<job>` URL and reads native related-job recommendations for that listing. Opening a result reads its native job description.

For 活动行 F2, connect the account in Desktop and enter a followed organizer’s numeric ID or organizer page URL. Orsus verifies the follow state and reads up to 30 public activities from the organizer’s first four pages.

Connect a Bahamut account in Desktop to read recent subscription notices that link to news, creations, forum threads, wall posts, or guild posts. Each read uses the current signed-in account. Enter a Bahamut creator’s account ID in F2 to subscribe to their public creations in Orsus.

Brunchstory, Bahamut, and Mixcloud recommendations read the public Recommended Articles, Featured Creations, and Featured mixes in publisher order. For a Mixcloud subscription, enter a creator’s username to read their published mixes. For an Apple Podcasts subscription, enter the show ID after `id` in the Apple Podcasts URL to read its episodes.

In Desktop, connect a Pixiv account to read the latest illustrations from followed artists, illustration bookmarks, or Premium browsing history. Following reads check up to two pages. Favorites reads up to 20 public and 20 private bookmarks, keeping one copy of each illustration.

Desktop can use the signed-in platform session to collect MyAnimeList suggestions, DeviantArt watched works, SoundCloud followed tracks, and updates from tracked mods on Nexus Mods. DeviantArt and SoundCloud also support selected public tag feeds. An active issuer grant takes precedence for the same operation. Without one, the Host uses the matching Desktop reader for manual reads and subscriptions. Native search and item details can use the platform's public Desktop readers when available. Private snapshots stay visible only for the account that supplied them.

Connect a GOG account in Desktop to read Dreamlist notifications about new stories and game releases. OpenXLab’s read-only public dataset archive supports keyword search and reads the original README when the selected dataset supplies one. Its saved-dataset list and current public revision metadata do not establish a native Following feed.

Connect a note.com account in Desktop and enter the URL of a private magazine it owns to read up to 25 saved article titles and links from the first page.

For Ko-fi F5, enter a creator handle or public profile URL to collect recent articles from the creator’s Posts tab. The public feed retains titles, original links, and visible previews. The Desktop member view uses the connected account and keeps its snapshots separate from the public feed.

Fanbox F6 can resolve only up to twenty creator IDs already saved in the browser’s history storage and open their profile summaries. It cannot collect new visits from the active Fanbox page, so creator-history collection remains partial. It supplies neither viewed-post history nor account-synced bookmarks. Micro.blog native detail reads the exact retained post from its conversation API.

Micro.blog F4 reads the native Bookshelves New York Times Combined Print & E-Book Fiction bestseller chart. Entries are ranked books, and their edition date identifies the chart issue. Opening the same ISBN returns the available book synopsis as a summary.

Sign in to Gumroad from the Desktop Feed panel to read updates for subscriptions in your buyer library. Orsus checks every library page within the read budget before collecting updates from purchases with content access. Retained entries include the subscribed product, update title, and delivery date. If the reader cannot finish checking the library, it reports a failed refresh.

Pocket Casts searches its public podcast catalog and returns the published show description when you open a retained podcast. Enter the show’s `https://pocketcasts.com/podcast/…` URL to collect up to 20 recent episodes through the same public read-only service. An Orsus subscription can keep collecting the selected show.

Enter a Steam store game URL to collect that game’s public announcement feed. The results contain links and excerpts from Steam’s RSS feed. An Orsus subscription can keep collecting the selected game’s announcements.

SteamDB F4 reads the latest Weekly Global Top Sellers announcement from SteamDB’s official Steam Community feed. It keeps the published order of the ten ranked entries, the week, and the exact SteamDB app links. The published list excludes free-to-play games. Opening a retained entry shows its rank summary.

Steam’s Recommendations flow in Desktop reads the public Featured & Recommended carousel. For the wishlist flow, enter a SteamID64 or the matching numeric profile or wishlist URL to collect up to 20 of the latest publicly visible wishlist additions. Enter `recent:<SteamID64>` to collect the up to three games shown under Recent Activity on a public profile.

With a signed-in Steam session in Desktop, enter `friends` or `followed` in F2 to collect the account's friends or followed games. Enter `wishlist` or `recent` in F6 to collect the account's own wishlist or recently played games. These selectors use the same account for manual reads and subscriptions.

Enter an itch.io project URL such as `https://tann.itch.io/slice-dice` to subscribe to that project’s public developer log in Orsus. Open a retained entry to read the developer’s post.

Enter an Ameba blog ID or a Brunchstory writer profile URL to subscribe to that blog’s public RSS in Orsus. In Desktop, sign in and leave the selector blank to read Ameba’s follow feed or public posts from up to 30 writers the Brunchstory account follows. Ameba reads recent titles and links from up to two pages. Brunchstory includes available RSS excerpts for writer posts; its feed for magazines and books is separate.

In Steam’s Topics or community flow, enter the game’s numeric app ID or its Steam Community General Discussions URL to collect its public threads. Open a retained thread to read the original post. Open a retained Steam store game to read its full store description.

On Datawhale, platform search covers public contributor discussions. Opening a discussion returns the original post. In Desktop, connect a Datawhale contributor account to collect Arena activity for projects the account follows or has joined.

In Desktop, sign in to ModelScope to collect recent model, dataset, studio, and article activity from its native Following tab. Alibaba Cloud collects recent articles, questions, and answers from the account’s followed authors. Baidu AI Cloud reads recent articles from followed authors and pages through notices for updates from followed authors, tags, and questions. DeepShare reads the latest update titles for subscribed columns.

For Alibaba Cloud’s Topics or community flow, enter a technical group URL or a label URL. A label’s Questions tab, such as `/label/ask_de-product-3-ecs`, collects the questions listed under that label.

In Desktop, leave the Alibaba Cloud Following field blank to collect from followed authors. Enter a technical group URL or ID to collect articles and questions from that group’s Latest tab. The connected account must already follow the group.

In Desktop, 36Kr’s rankings flow reads the publisher’s popularity chart. Both Gitee catalog entries read the daily Hot Projects list. For Gitee’s Topics or community flow, enter `owner/repo` or a Gitee repository URL to collect public issue events and comments. Connect an OSChina account in Desktop to read its Following tab for 动弹 posts, public blogs and news from followed authors, and blogs from followed circles. Open a retained public 动弹 to read its original text.

In Desktop, the Following flow reads recent posts from the connected account’s followed topics and joined circles. Enter a topic or circle URL, `topic:<id>`, or `circle:<id>` to collect the first page of its newest posts. For creator updates, append `@<profile-token>` to collect that creator’s newest posts across the selected view’s pages. Open a retained public 想法 to read its body.

51CTO’s ranking reads the 24-hour Blog reading chart in published order. Open a retained entry to read its public blog article. Connect a 51CTO account in Desktop to read the first page of its Blog Following tab.

For Snapchat F4, enter a hashtag such as `#SportsTrivia` to collect public Spotlight posts in the hashtag page’s descending view-count order. For Lemon8 F4, enter a US topic URL or its numeric ID to collect the first page of the topic’s Popular tab in Lemon8’s order. Open retained posts for the public Spotlight caption or Lemon8 article body when available. Snapchat Discover retains native story IDs and image/video references. Its share links open creator profiles, media URLs can expire, and no transcript is supplied.

Snapchat F2 reads the signed-in account’s native Friends Stories. It retains available plaintext media references; an encrypted story supplies only its caption summary and is omitted when no caption is available. TikTok Live F4 requires a creator handle with an active room and reads that room’s native Top Viewers chart, whose order reflects Coins, Gifts and watch time.

Facebook Watch F2 reads the first twelve videos in the signed-in account’s native Latest Watchlist. It retains caption metadata as summaries, without full video content or transcripts.

BeReal F2 and F5 use an existing account through Desktop’s isolated official Prelude verification and explicit SMS request. Pending identity checks must be completed in the official app. F2 reads the current native Friends page, applying the account’s fresh daily-post and tagged-post visibility rules; F5 selects an exact friend username from that same page. Results are caption and media metadata summaries. Feed does not register accounts, publish posts or mark posts as seen. Plain Web cannot perform this verification.

YouTube Shorts F4 reads Top Songs on Shorts for a country and daily or weekly period, such as `GB/weekly`; the default is US daily. Entries retain period and rank and describe songs, rather than individual Shorts rankings. Epic Games Store F5 requires `epic-games` and reads the official Epic Games News channel’s article titles, links, and available absolute publication dates. It does not aggregate other publishers or native follows. Public browser verification may be required.

Epic Games Store F2 requires `gmail` and a separate Gmail browser sign-in. It reads delivered Store newsletters from the official `email.epicgames.com` domain after checking the current recipient, original sender, Gmail DKIM verification and native subscription fields. It retains readable message bodies and excludes security and transaction mail; other Epic follow updates are outside this mailbox selection.

The 51job ranking reads the public Hot Openings list for the default city shown to guests on the mobile homepage. Connect a 51job account in Desktop to read its job recommendations and active job subscriptions. For employer updates, enter the employer’s public mobile 51job recruitment page URL to collect its current job listings. In Desktop, a connected BOSS recruiter can collect up to 20 active listings from their own recruiter account.

招聘职位变动 reads 51job’s public 专场推荐 in Desktop and the guest city’s 热招职位 on the Host. Open a retained posting in Desktop to read the job description from its matching mobile page.

The Hugging Face Chinese community ranking reads public models tagged `chinese` in Hugging Face’s trending order. Maven Central’s ranking reads the Sonatype homepage’s most popular packages over the last 90 days. For Maven Central updates, enter a `groupId:artifactId` pair to read up to 20 dated releases from the public repository.

Sign in to WeRead from the Desktop Feed panel to collect the books shown in the homepage’s **猜你喜欢** recommendations. Product Hunt’s ranking reads the public **Daily Featured** leaderboard in the published order for the current Pacific date. Desktop F2 requires one followed maker URL such as `https://www.producthunt.com/@maker` or launch-tag URL such as `https://www.producthunt.com/topics/robotics`. Orsus verifies that selection in the visible native followed list, then reads only its displayed launches. A selection outside that list fails. With publisher authorization, the separate issuer connection pages through followed makers and tags and returns recent launches. Sign in to Instructables through the Desktop Feed panel to collect recent published projects from the account’s followed authors and categories. Open a collected public project to read the provider’s written steps when available.

Booking.com F4 accepts `2025` or `2026` for the official Most Welcoming Cities rankings. Airbnb F4 accepts `2026/uk-rural` or `2026/uk-city-fringe` for UK summer search growth. Skyscanner F4 accepts `2026/emea/searches`, `2026/emea/growth`, and the same metrics for `apac` and `amer` from the publisher’s Horizons report. Skyscanner F5 reads the official Partners News and Case Studies RSS and supports search and article detail on that newsroom. Expedia F4 accepts `2026-q1/ski` or `2026-q1/beach` for the Traveler Insights search-growth lists. Choose `2026-q3/apac`, `2026-q3/emea`, `2026-q3/latam`, or `2026-q3/noram` to read the top ten destinations searched by travelers from that region in the Q3 Travel Trends report. If Expedia asks for verification while opening the default 2026 Island Hot List, complete the check in the Desktop browser and retry the read. Google Maps F4 accepts a selector such as `2026/chicago/directions` or `2026/atlanta/budget` for one city’s winner in the Fan-Favorite Dining List. The supported cities are Atlanta, Chicago, New York, San Francisco, Seattle, London, Melbourne, Montréal, Santiago, and Tokyo; enter lowercase city names with hyphens and no accents. AP F4 reads headline links in the order shown by the AP News homepage’s Most Read section.

Yahoo Finance F4 reads the first five US-listed equities from the official Most Active Stocks screen in trading-volume order. [Yahoo Finance Most Active Stocks](https://finance.yahoo.com/research-hub/screener/most_actives)

Cointelegraph F4 preserves the publisher’s 24-hour Most read article order. CoinDesk F4 reads the homepage’s Most Read articles in Desktop.

LinkedIn F4 accepts a specific [Top Content](https://www.linkedin.com/top-content/) topic URL. It reads the public member posts in LinkedIn’s published position order and retains the posts’ original text. Category pages list topics and require choosing a topic before reading.

CoinGecko F4 follows the provider’s 24-hour coin search trends. Native search looks up coins and item details show the provider’s English asset description. For CoinGecko F5, enter a coin ID such as `bitcoin` or its CoinGecko asset URL to retain daily USD price, market cap, and 24-hour volume at midnight UTC. MarketWatch F4 reads the publisher’s Most Popular articles. Desktop opens MarketWatch article search and details, and reads Benzinga’s Trending Stories and public story text.

The Economist’s Desktop reader uses the homepage list of stories most read by subscribers when the publisher permits browser access. Glassnode’s connected Studio account can read the large-cap asset gainers for the past 24 hours.

Investing.com F6 reads saved instruments across all watchlist and holdings portfolios. Select the English or Chinese source and sign in on that edition’s own portfolio page. Item IDs are `portfolio:<portfolioId>:<instrumentId>`; exact-item reads recheck the same account and saved membership before returning instrument and quote summaries. Portfolio quantities, cost, and profit or loss are outside that summary.

Tonghuashun F1 reads the native public recommendation list; Tiger Community F1 reads the public homepage’s Featured list. Both open the same article’s available native body. Machine Heart F4 accepts `https://www.jiqizhixin.com/awards/2021/events` for the dated 2021 TOP10 event archive; this archive does not supply a current hot list.

腾讯自选股 F2 and F6 read the account’s native selected watchlist group and return its securities with quote text. Leave the resource blank for the page’s current group, or enter a positive numeric group ID such as `9`; the reader retains `stock:<group>:<symbol>` IDs. Host F2 also accepts a security symbol such as `sh600519`, `hk00700`, `usAAPL`, or `jj000001`, or its exact `https://gu.qq.com/<symbol>` URL, for a public quote subscription. F1 opens the separate Wzq sign-in page and honors its recommendation preference; the watchlist login does not authorize that page.

In Desktop, connect Amazon US to read Top picks for you. F2 reads the first Publication Date grid for authors shown on the account’s Who You Follow page and the first product grid of followed Brand Stores with a New or New Arrivals tab. Select Who You Follow to read the roster. In F6, enter `lists` for the open owned list, `history` for recently viewed products shown in the Browsing History grid, or `orders` for products shown in the current order history. Each read checks the current account. Opening a retained product reads its public description, book synopsis, or features.

Connect Etsy in Desktop to read named homepage recommendations. F2 accepts `shops`, `people`, or `activity` for favorite shops, followed members, or the home activity from people you follow. F6 accepts `items` for favorite listings or `history` for the recently viewed listings shown on the home page. Opening a retained listing reads its public description. Etsy may deny access to its website. Etsy F4 keeps only the first feature page’s candidates whose exact listing exposes Etsy’s sales-based Bestseller badge, preserving feature order and the same listing’s description. This is a badge-confirmed subset, not a global sales ranking. Etsy F5 accepts a public shop URL and collects up to 20 listings in the shop’s Most Recent order.

Sign in to Pinduoduo in Desktop to read the first page of followed stores and their native 关注动态 updates. Sign in to Temu to read the initial Followed shops roster and shop update cards, including products shown on each card. Sign in to SHEIN in Desktop to read product recommendations shown in the US Personal Center. SHEIN F5 accepts a store code and reads product cards from the selected US storefront’s New Arrivals and All Discount sections when present.

Sign in to Pinduoduo in Desktop to search for products. Pinduoduo F5 accepts a numeric store ID for new arrivals. Append `/moments` to read the selected store’s published posts and promotion text. Temu F5 accepts a numeric store ID for Most Recent products. Append `/offers` to read the store’s published offer terms when the site shows them. Sign in to Vipshop in Desktop to search for products and read a selected product’s published title and specifications. Enter a brand store ID in F5 to read the first batch of products and coupon terms from that store’s 品牌动态 tab.

Dewu F3 takes a topic ID. It retains text that the provider supplies with the topic’s published post cards. Native item reads return the exact public image post’s caption and original image links from its share document. Video shares and unavailable bodies return no body.

Dewu F1 requires a canonical fast.dewu product URL, optionally with its native sale-property selection. In the normal portrait Desktop page, sign in with the provider’s phone/OTP form to read the first twenty native related-product recommendations. The reader verifies the selected SPU and native property and returns product summaries; it does not provide a complete homepage or community recommendation timeline.

Sign in to JD to read the followed-store list and up to three New Arrivals items per store. SHEIN F2 collects verified New Arrivals and All Discount products from stores rendered on the signed-in Following page. The read fails when it cannot verify any product updates.

Connect Airbnb in Desktop to read stay cards on the signed-in homepage. F2 defaults to Shared trips, which reads the first Travel Map page of trip cards shared by accepted connections. Select Connections to read the roster. Airbnb F5 accepts a numeric host ID and reads the public stay and experience cards visible on that host’s profile as a current snapshot. Native stay search takes a destination. Open a retained stay or experience to read its public description. Booking.com F1 reads the signed-in homepage’s personal accommodation panel when the provider displays it.

For Shopify in Desktop, select OLIPOP, Bombas, Allbirds, Death Wish Coffee, or Tentree by storefront HTTPS origin. The subscription and update flows read the selected store’s recent product changes. The ranking uses its official bestseller order, and item detail reads the storefront’s public product description. To search a store, enter its HTTPS origin followed by the keywords, for example `https://shop.bombas.com socks`.

In Desktop, enter a Trustpilot business review page URL in F3 or F5 to collect its latest public review page and company replies. F5 timestamps each item by its latest visible review or reply change. Open a retained review for its complete text. F4 accepts a country and category such as `GB/money_transfer_service` and preserves Trustpilot’s Highest number of reviews order. Google Maps F3 accepts a place CID or CID link and collects the public Overview review cards and visible owner replies. In F5, enter the `posts.gle` share link from a public Business Profile update to collect text from up to ten recent owner posts for that place. Open a retained item to read the available post text.

In Desktop, enter the Tripadvisor destination forum’s `https://www.tripadvisor.com/ShowForum-…html` URL in F3 to read or subscribe to its first page of public topics. Native search queries Tripadvisor Forums. Open a retained topic to read its original post and replies from up to two pages.

Enter a Yahoo Finance ticker such as `AAPL`, `0700.HK`, or `VOD.L` in F2 or F5 to collect stories tagged with that ticker in Latest News. A Yahoo Taiwan symbol such as `2330.TW` uses the official Taiwan ticker news RSS. F5 also accepts a Yahoo Finance author URL. Yelp’s annual US restaurant awards reader accepts `2025` or `2026` for the top ten. Add `/2` through `/10` to read the remaining ranks in groups of ten. In Yelp F3, enter a Talk city such as `la` or a category URL such as `https://www.yelp.com/talk/la/category/Food` to read up to two pages of public conversations. Native Talk search uses the location Yelp selects for an anonymous visitor. Open a retained conversation to read its opening message. In Desktop F5, enter a Yelp business alias or its `https://www.yelp.com/biz/…` URL to collect up to 30 posts from Updates From This Business. Prefix the same selection with `reviews:` to collect the first page of Recommended Reviews. Orsus retains complete review text when Yelp displays it and retains an excerpt when Yelp offers a Read more control.

Yelp F1 requires a Discover city slug or exact `https://www.yelp.com/collections/city/<city>` URL. It reads public Featured collections, and opening one reads its businesses across native collection pages.

飞猪 F2 currently supports only the native Marriott shop’s official publications, selected by seller ID `3504342744` or its FliggyShop URL. Sign in normally to Taobao; the current account must already follow that shop. It reads the native first 20 official works in provider score order, including Marriott’s Tmall and overseas official channels. This limited view does not cover other shops, the complete Following list or a chronological archive. Open a retained work for its available HTML or video caption, without a transcript.

穷游 F4 reads the native Biu 热门 list. F5 requires a Biu author ID or `https://biu.qyer.com/u/<id>/` URL and reads that author’s current posts; opening a post reads its available native body. F2 uses the same author selection and requires sign-in plus native confirmation that the current account follows that author.

In Desktop, sign in to Yahoo Finance to collect your saved lists in F6. Search by a list title or ticker, then open the result to read the list's symbols. [Yahoo Finance watchlists](https://finance.yahoo.com/watchlists)

Messari F4 reads the first 20 entries on the Blockworks Intel Largest Projects by Market Cap board in the publisher's order. Messari author updates use the corresponding Blockworks Intel author slug. Scheduled reads collect public report metadata. Opening a free report reads its published text. For paid reports, choose **Connect**, then **Sign in to Blockworks** on the publisher’s authorization page. Opening a collected report reads its full text when the connected account has access through Blockworks MCP. [Blockworks Intel projects](https://app.blockworks.com/projects)

With an approved eBay US application, connect your eBay account to read saved searches and followed sellers, plus your default Watch List and the first three custom Watch Lists. Saved searches and sellers appear as account entries. List items include a product link when eBay supplies a matching listing identifier. The reader covers the first two pages of each default list and the first page of each selected custom list. Desktop can read up to 20 newly listed items from a selected seller on the public eBay US site. Enter the seller username or use `seller/9355` to select a category. Open a retained item to read the seller’s description when the listing page is available. The issuer’s Browse connection still requires an approved app and a specific category.

Without an issuer application, eBay F6 offers normal Desktop sign-in and reads the US default Active Watchlist’s native first page. It excludes custom lists, ended listings and browsing history. Opening a retained listing can read the same item’s seller description.

eBay F2 requires `gmail` and separate browser sign-in to the first Gmail account receiving English-US saved-search alerts. It collects up to 20 matching delivered alerts after checking the current recipient, exact `ebay@ebay.com` sender, Gmail DKIM verification and native saved-search links. It retains the readable alert body; other markets, languages and Saved Feed content are outside this selection.

For WordPress.com F2, enter a public WordPress.com site URL to collect that site's RSS or connect a Reader account and enter `reader` for its native Following timeline. Eventbrite F2 reads up to two pages of public events from a selected organizer the connected account follows. For Eventbrite F5, enter a public organizer ID or connect an approved Eventbrite account and enter `organizationId/organizerId` for published events in an organization you can access. Open a retained authorized event to read the current published description.

博客CMS公开API F2 and F5 accept a public HTTPS publication or author page, or a direct RSS, Atom, or JSON Feed URL. The reader discovers the page's advertised same-origin feed and retains its supplied text. Select an author archive to limit updates to that author. Sites without an advertised feed require the direct public feed URL; external feed hosts are not followed automatically. Public feeds do not grant access to subscriber-only posts.

For Drive F5, enter a file ID or a folder ID followed by `/folder`. Append `|people/accountId` to limit the recent activity snapshot to one actor. For Feishu F2, enter a direct Docx link for a bounded text snapshot or a Base link with `?table=tbl…` for a page of up to 20 authorized records. A Base link may include `&view=vew…` to select the view. Append `|offset/20` to start the page at the twenty-first record. In F2, append `|history` to a Docx link for version events or `|history/rec…` to a Base link for up to three pages of one record’s history. F5 accepts the same Base history selection. Append `/before/30` to that selection to start at version 30 or earlier. Append `|author/ou_…` to find records whose visible system fields identify that person as creator or latest editor. This selection pages through exact creator or latest-editor matches until the snapshot is full or the view ends. Append `/offset/20` to start from an explicit position in the selected view. For Docx, append `|author open ID` for comments or `|history` for version events. Add `/ou_…` after Docx `|history` to limit those events to one editor. In Desktop, sign in to Plurk to read up to 20 recent original posts by followed authors. The reader pages through the native Following list, then scans home timeline pages until it has enough matching posts or reaches the end. It reports an error if it reaches the read budget before either condition. A connected publisher grant can also read followed authors’ posts.

Feishu Base and version reads use a local workspace connection. On first use, approve the app in Feishu and then approve reading as your account. The Host stores the resulting credentials securely. Reconnecting reuses the approved app. The existing Docx and comment connection is managed separately under the same source. Workspace or tenant policy may restrict either approval. Base record history includes changed field names, operators, timestamps, and before and after values for supported simple fields. [Feishu app registration](https://github.com/larksuite/node-sdk#app-registration) · [Document history](https://github.com/larksuite/cli/blob/main/skills/lark-doc/references/lark-doc-history.md)

Expedia F5 reads the latest page of releases in Expedia Group’s public PR Newswire channel. Subscribe without a resource to collect the headlines and open a retained release to read the publisher’s text. With an Expedia investor newsroom viewing seat, enter `newsroom` to view licensed headlines, publication dates, and links. The licensed items stay out of retained searches, automatic collection, and model tools.

In Desktop, sign in to Element and select a Matrix room by ID or alias. Enter `joined` in F2 for recent updates from all joined rooms, or separate up to three selected rooms with `|`. F3 and F5 can preview an unjoined room when the homeserver exposes world-readable history. Append `|author/@name:server` in F5 to filter a room by sender, or enter `joined|author/@name:server` to check all joined rooms. Each read returns up to 20 messages. Explicit room history without a sender filter checks up to three pages per room. For native search, enter a joined room ID or alias followed by `|` and search terms. The homeserver searches plaintext messages in that room. For joined rooms, Element loads matching encrypted events into its own timeline and uses the signed-in device’s existing keys. If the read reports unavailable, check that the same Element device can open the requested room history. For Trello F2 or F5, enter the public board’s eight-character short ID to read recent card actions, including comment text when returned. For public Notion F2 or F5, enter a page UUID with hyphens to read the selected page’s latest edit time and a bounded text snapshot. Confluence F2 requires an authorized Atlassian cloud ID and reads that account’s watched pages.

For Kugou Music, select Connect in Feed, scan the code in the Kugou Music app, and confirm there. The Host verifies the account before saving the native credential. F2 merges recent releases from followed singers with recent activity from followed users. It checks the full singer and user lists, excludes recommendations, and retains available post text within the Feed Host’s snapshot limits. In F6, choose History for native listening history, or Favorites for the cloud library from the separate Desktop website session. Existing Favorites subscriptions keep their website connection. An expired native grant requires a new scan. Disconnect removes the saved native credential from the Host. [Kugou Standard login protocol](https://github.com/MOPELotus/TuneWeave/blob/84bc7b34935198caa40f612876f4624a17b40221/crates/tuneweave-provider-kugou/src/login.rs)

For Qingting FM F2, sign in through Desktop and enter an album URL such as `https://www.qtfm.cn/channels/214349/`. The reader verifies that the current account has natively saved or subscribed to that album, then reads its first program page in the provider’s default sequence order. Dates reflect native update times. Program detail supplies an introduction summary, without audio or transcripts.

Lizhi FM F1 reads public podcast recommendations from Discover. Open a retained podcast to read the creator’s introduction. F4 preserves Lizhi FM’s Popular chart order and opens the selected episode’s show notes when the publisher provides them. [Lizhi FM Discover](https://www.lizhi.fm/)

For Douban FM F1, F2 and F6, authorize the existing account in Feed’s dedicated trusted Desktop sign-in window. F1 reads the native 私人兆赫 queue. F2 reads the initial native Following page of up to ten posts, retaining their content and music-attachment descriptions as summaries. F6 reads native saved-song membership and matching track metadata in source order. Song items contain artist and album summaries, without audio or lyrics. Closing sign-in preserves a previous connection.

Sign in to an existing Lizhi phone account in Feed with its ordinary password. The password is not retained; connection requires the native subscription reader to accept the issued UID and session. F2 reads the current native page of subscribed voice updates and supplies metadata and available descriptions as summaries, without audio or transcripts.

Use Desktop to authorize 央视频 F2 with an existing mainland-China phone account and SMS code, completing the official interactive verification when requested. It reads supported video cards from the current native Following page and retains title and description summaries for saved-item search and reading. It does not supply independent platform search or full article/video bodies. Plain Web cannot complete the interactive challenge.

For Douban FM F5, enter a public creator profile link or its numeric account ID. The Host reads the first page of playlists published by that creator. Open a retained playlist to read its description as a summary. [Example Douban FM creator profile](https://doubanfm.kuwo.cn/m/user.html?idType=1&id=4294967954)

In Desktop, sign in to Telegram Web to read its Recommended Channels board in F4. Telegram orders the public channels using the signed-in account’s joined channels. Search collected entries to find a channel and open its Telegram link. The board shows the entries Telegram supplies to that account.

After linking WhatsApp Web in Desktop, WhatsApp Channels F2 merges recent updates from the account’s full followed-channel list. Choose Followed channels to see the channel list itself.

For Discord in Desktop, use `web/serverID/updates` in F2 for announcement crossposts delivered to authorized channels in that server. Join server IDs with `+` to merge their crossposts. Use `web/serverID/following` for the server’s followed-channel list or `web/serverID/channelID` for a selected destination. F2 requires permission to view channels, read history, and manage webhooks for the destinations. Server-wide reads also require permission to read the server’s webhooks. Collection fails if Discord hides an accessible destination’s follow source or the verified follows change during the read. F3 shows channel messages. F5 shows one author’s messages in an announcement channel. The separate bot connection accepts the channel URL and requires the publisher’s bot in that server.

With a publisher viewing seat, enter a numeric Etsy shop ID or an exact licensed AP byline in the corresponding F5 flow. Etsy shows active public listings. AP shows eligible headline metadata. These views stay out of automatic collection, saved searches, and model tools.

Nextdoor F1 reads the native For You posts of a verified neighbor signed in through Desktop. For F2, enter the Nextdoor page URL of a neighborhood the same account follows. F3 reads a public neighborhood URL or searches posts through the verified Desktop account. F4 reads the city trending preview in Nextdoor order. F5 reads updates from the selected public agency or Business Page URL. A verified neighbor signed in through Desktop can enter `self` or a Nextdoor neighbor profile URL to collect posts by that author. A Business Page can supply up to three Activity posts without individual post links. Public share and agency post pages provide native detail for retained items that have those links.

A licensed Nextdoor viewing seat enables geographic keyword searches in F3, the city digest in F4, and agency digests in F5. Enter `topic:37.453,-122.181,5|weather`, `city:Buffalo,SC,US` or the exact Nextdoor city ID, or `agency:` followed by the numeric agency ID. The broker returns links and excerpts for these views without retaining results. A connected verified neighbor can also enter `self` in F5 to read their own recent posts through the Publish API. [Nextdoor broker configuration](../../../services/feed-auth/README.md)

For Odnoklassniki F4, enter `group/` followed by a public group's numeric ID. The feed preserves the order of the group's Popular Topics section and opens individual text posts when the provider supplies a body. The separate Popular Discussions tab in the mobile app is outside this feed.

To read AliExpress F5, connect a seller account and enter the account's authorized store ID or storefront URL. The feed shows recent active products created by that seller.

AliExpress F1 reads the first native page of up to 60 public guest recommendations. F2 requires normal buyer sign-in and a store ID or canonical storefront URL; the server must confirm the buyer and the native store page must confirm the follow before the reader returns its first 40 newest products. 闲鱼 F2 requires a selected seller already followed by the current signed-in actor and reads the first 20 native product updates.

**Search saved items** matches text in retained snapshots. **Search this platform** submits a native query and preserves the returned order. For a source with independent instances, enter the site's HTTPS URL before searching. Open an item using the reference from a feed read or search. The detail adapter uses the instance that supplied the item, and a signed-in item stays visible only while its account still matches. Public detail readers can enrich an item obtained through a signed-in feed or search; the item remains bound to that account before and after the detail request. The reader can return a provider body, a summary, text extracted from a supported public article page, or an unavailable result. NeurIPS Proceedings and papers from a selected PMLR volume return the published abstract as a platform summary. A native result is not a full-text guarantee: item identity, provider scope, and the returned body or summary remain distinct. Account rosters and saved-search settings are not delivered content updates.

For V2EX F3, enter a node name such as `python`. For DEV F3, enter a tag such as `rust`. For DEV F5, enter an author username such as `ben`. NodeBB F3 takes the HTTPS base URL of a public NodeBB instance. 2chan Futaba F3 takes a board URL such as `https://dat.2chan.net/v/` and retains the opening post from each thread on the board’s first page. For F5, add `?trip=◆` followed by the ten characters of a public tripcode on that board. This retains matching opening posts and displayed replies from up to two board pages.

In Desktop, Fishbowl F1 reads the signed-in account’s recommended Home posts. For F2, enter a joined Bowl’s handle or URL to read up to two pages of its newest posts. For F5, enter `https://www.fishbowlapp.com/fb/me/posts` to read up to two pages of the signed-in account’s own posts. Saved posts stay tied to that account.

Quora F3 retains available previews from visible cards on the selected Space. A preview on a standalone Space post opens as a summary.

For Stack Exchange Network F3, enter a site hostname or HTTPS homepage such as `superuser.com` to read its latest public questions. Native search defaults to Meta Stack Exchange. Enter `site:superuser.com network` to search Super User for “network.” In Desktop, connect Stack Overflow and choose Favorites or History in F6. Favorites reads the first two pages of All saves and includes visible private notes. History reads up to five entries from the account’s Recently Viewed Posts panel.

Medium F4 uses the tag archive’s all-time Most Read order. It defaults to Technology and accepts a tag slug such as `programming`. It returns story metadata. WordPress.com F4 uses the Reader Discover popularity order for its default dailyprompt and wordpress topics or one entered tag. Open a ranked WordPress.com item to read its public Reader article when available.

V2EX and 52破解 send queries to the search services linked by their own sites. Desktop opens 52破解 threads in an anonymous browser session. Lobsters supplies a body for submissions that contain text. Opening a retained Disqus F4 thread shows up to 20 approved public comments as a summary.

Misskey and Pleroma/Akkoma search public posts on the selected HTTPS instance. Pixelfed F3 accepts one hashtag and returns matching public posts. Local posts have ActivityPub captions when available; federated posts include the text supplied by the selected site. Pixelfed does not expose general caption search. ActivityPub F5 accepts an exact public object ID on the selected HTTPS instance. Nostr searches public text notes through the bundled relay index and checks the event ID before returning the note body. Truth Social searches public posts through its signed-in Desktop session.

For F3, enter a Bangumi group URL or slug, an AniList anime or manga page URL, a Game Jolt community or channel URL, a Goodreads group URL or ID, or the exact HackerOne program display name. Bangumi and Goodreads provide topic openings, Game Jolt provides post text, and AniList provides public list activity for the selected work. HackerOne returns public disclosures with the original report or available public discussion excerpts. When neither is available, the provider may supply a generated summary.

For public items from supported publishers such as BBC, The Guardian, TechCrunch, and The Paper, the collector can show text extracted from the original article as a summary. It tries platform detail first and uses the publisher page only for a retained public item with matching article identity. A page that requires a login or payment leaves the existing feed summary available.

In F5, 虎嗅, 钛媒体, 少数派, 雷峰网, 澎湃新闻, 界面新闻, and 观察者网 search their public article indexes. CSDN资讯 searches CSDN's public blog articles. 虎嗅 accepts up to ten characters per keyword query. Opening a retained 少数派 or 机器之心 article returns its body when the public article API supplies a matching record. Other supported publisher pages return extracted text as a summary. If a page is unavailable, the search excerpt remains available when the publisher supplied one.

To collect a 少数派 author in F5, enter the slug or the public profile URL, such as `https://sspai.com/u/ee0vj778/posts`. An author's numeric ID also works. For 雷峰网 F4, enter a category slug such as `industrynews` or the matching category URL. The flow preserves the order of that category's 热门文章 section.

界面新闻 F4 collects the 最热 sidebar on the publisher's news channel page in its displayed order. Opening a retained article shows a summary extracted from the public article page when available.

财新 F4 collects the publisher's 热点新闻 article list in the order shown on its search page. F5 can query the publisher's article index. Opening a retained article shows its public share synopsis when available.

央视新闻 F4 reads CCTV-13’s 热门栏目 programme cards in their displayed order and opens the retained programme’s public synopsis. Engadget F4 reads the category winners in Engadget’s Best of 2026 awards and opens the retained winner’s public rationale. On Desktop, Bloomberg F4 reads the first 30 ranks in the daily Bloomberg Billionaires Index and opens the matching public wealth profile. If Bloomberg requests browser verification, complete it in the platform window.

On macOS, authorize local Apple News Saved Stories from Feed. If macOS denies access, grant Orsus Full Disk Access and retry. Authorization persists for the current OS user and fixed News store; disconnecting hides its retained items. F6 reads recent saved story IDs and native save times, then retrieves matching public share titles and available summaries. Save time is not article publication time. This operation does not sign in to an Apple Account or read browsing history, cloud collections, or full articles; other operating systems report it as unsupported.

Apple News F5 requires a native channel `T…` ID or exact `https://apple.news/T…` share URL. Authorize that local channel-cache read separately from Saved Stories. It reads the current OS user’s cached channel article IDs and matching public share titles and available synopses. News itself must populate and refresh the cache. This macOS-only read does not supply live Apple cloud-account identity, full articles, Today, Following or Trending collections.

Apple News F2 uses a third, separate local following-cache authorization. Select a native channel `T…` ID or exact `https://apple.news/T…` URL that the current OS user’s native subscription records actively follow. It checks that membership before and after reading the selected channel cache, excluding muted, pending and automatic-favorite entries. News must refresh this local cache; it is not a live cloud Following aggregate. F5 and Saved Stories authorization do not authorize F2.

Apple News F1 and F4 require a separate editorial-cache consent on macOS. F1 reads cached native editorial Top Stories; F4 reads the ordered ArticleList referenced by the cached Trending configuration. Neither asserts complete personalized Today or the currently active region’s live chart. Local oldest-file modification time describes cache freshness, not article publication or active-region proof. Multiple eligible configurations report ambiguous-cache instead of selecting one. Saved, channel and following grants do not authorize these views. All four decode copied bytes with a script runner that macOS ships, whose first start can take longer than `timeoutMs`; the connection then reports `failed`, not a damaged store, and a retry works.

On Desktop, Reuters F4 reads up to four Trending Stories in the publisher’s More menu. F5 requires an author slug and reads the first page of that author’s public article titles and synopses, checking publisher attribution. Native detail reads the exact retained article and marks omitted media as truncated. Publisher verification may block access; the synopsis remains available when the article cannot be read. An `apple.news` share link alone does not authorize local News collections.

On Desktop, Associated Press AP F5 accepts an AP News reporter profile URL and collects the first page of that reporter’s public articles. Open a retained article to read its visible bylined story or public share synopsis. Use the platform verification window if AP News requests browser verification.

Nikkei Asia F4 reads the homepage’s Most Read list. Desktop reads CNBC’s Trending Now, Science’s past-month Most Read news stories, and The Wall Street Journal’s Most Popular Opinion list. The feeds preserve the publisher’s order and show public article synopses when available.

For 智联招聘 or 猎聘 F5, enter the employer ID or its public company URL. The flow reads up to 20 listings from that employer's jobs tab. Both sites support public keyword search. 猎聘 search uses the built-in Desktop browser. Opening a retained posting shows the public preview on 智联招聘 or the public description on 猎聘.

猎聘 F4 reads the public IT channel’s 热招职位 list in its displayed order. Opening a retained posting shows its public description when available.

拉勾招聘 F4 reads the campus site’s 投递热门榜 in publisher order. Retained postings include the employer and salary when the card supplies them. F1 reads the campus 热门推荐 section’s 投递热门榜 cards, rather than personalized account recommendations. F5 accepts an employer’s numeric ID or `/gongsi/…html` URL and reads its first ten current postings, without claiming native follow membership.

拉勾招聘 F2 requires a numeric company ID present in the current account’s native first page of up to fifteen followed companies. It reads that company’s first ten current job cards and rechecks the account and follow membership. Retained reads supply job summaries; this is neither the complete notification feed nor full job descriptions.

脉脉招聘 F4 reads the first set of positions shown under 企业AI热招岗 in the public AI Talent Festival. It keeps the displayed company and job order. For 脉脉招聘 F5, enter a public company profile URL or its code, such as `aA2Q8lMS`. The feed keeps public open positions from that company and omits recommended positions from other employers. Open a retained item in Desktop to read its public posting when 脉脉 serves the detail page.

Connect Maimai’s native account in Feed with phone verification, completing any image or official interactive Yidun challenge before entering the SMS code. Only a verified existing account creates a grant; registration or additional account checks belong in the official app. Failed or cancelled reconnects preserve the previous grant. 脉脉 and 脉脉职场动态 F1/F2 share the native social Recommended and Following pages; 脉脉招聘 F1 reads job recommendations, while F2 requires an active saved job subscription and reads its recommended-items page. These are finite first native pages with list summaries, not full article or job bodies. The persisted grant supports automatic collection and account-scoped retained search/read independently of browser or issuer sessions; disconnection hides those private items.

For 脉脉 or 脉脉职场动态 F3, enter a public topic share URL such as `https://maimai.cn/n/content/global-topic?topic_id=vbMo8mr1`. For F5, enter a public creator share URL such as `https://maimai.cn/n/content/gossip-profile/DUEaG5jfJQo`. The topic feed retains public posts tagged with that topic. The creator feed retains the posts shown on that creator’s public profile. Both accept the corresponding topic code or creator ID and provide text excerpts when available. 脉脉 F4 preserves the numbered topic order from 脉脉热榜. Open a chart entry for the public topic’s summary.

BOSS直聘职位流 F4 reads the homepage’s 热招职位 categories and preserves the displayed order within each category when BOSS serves the public page. In Desktop, both BOSS sources offer job-seeker recommendations through a signed-in BOSS session. F5 takes a company profile URL (`https://www.zhipin.com/companys/<id>.html`) or its company ID and keeps the openings in that profile’s 在招职位 section when BOSS serves it.

BOSS直聘职位流 F2 takes an employer’s company ID or profile URL and reads that employer’s native opening updates only when the current job-seeker account has the required VIP access and an existing subscription to that employer.

In F4, 少数派 returns its first page of Hot Content. 知乎话题与圈子 returns the 热门话题 list from the public Topic Square. Both preserve the provider's display order.

The Guardian's F4 reads the publisher's public Most Read list across editions and keeps its displayed rank.

For 携程 F4, enter a public city attraction ranking URL or its numeric ranking ID. The first displayed page keeps the provider's rank and links each result to the selected attraction.

For 马蜂窝 F3 in Desktop, enter a regional community selector such as `rudder/34` for 川舵 or `rudder/14` for 冀舵. The reader keeps the posts shown in that community’s Latest Posts tab. A legacy group ID or URL selects matching posts from the main group directory.

For 美团 F4, enter `blackpearl` for the Black Pearl Restaurant Guide, `blackpearl/北京` for a city, or `blackpearl/北京/北京菜` for a city and cuisine. The first page keeps the guide’s display order and diamond grades. Open a retained entry for the guide card’s summary and restaurant link.

In Desktop, sign in to 汽车之家 and select **Followed creator updates** in F2 for recent articles and videos in Chejiahao’s own following feed. **Followed authors’ forum posts** reads main forum posts from the first five authors shown in your profile preview. For F3, a numeric ID selects a vehicle forum. To read an owner community, enter its public forum URL or its `o-` ID. The reader keeps the latest-post order across up to three pages.

For 汽车之家 F5 in Desktop, enter a Chejiahao creator ID or the creator’s `/Authors/` URL to read recent published works. The retained article opens its published body, and a retained video can open a description if the publisher provided one beyond its title.

Sign in to 飞猪 in Desktop to read a selected supplier’s updates in F5. Enter the numeric supplier ID or the supplier’s WeiTao updates URL. The reader follows up to four pages of the supplier’s default tab. Native keyword search reads travel-product cards from the first H5 results page, retaining the product ID used by the excerpt detail reader. Hotel, flight, creator content, and later search pages are outside this query. Unrecognized or challenged pages fail visibly.

After signing in to 懂车帝 in Desktop, choose platform search and enter a keyword to find articles or videos. Open the retained item to read the provider’s available text.

For 携程, 马蜂窝, and 懂车帝 F2 in Desktop, sign in to read recent supported posts by authors on your following list. The reader checks each page of the list and fails the refresh if the provider stops responding before the list is complete. 携程 and 马蜂窝 read travel notes; 懂车帝 reads works from creators’ profile feeds.

Hacker News F4 keeps the official Top feed order and links each item to its discussion. Keyword search can find stories outside the current Top feed.

Pinterest F4 reads Pins from the published US save trends in Pinterest Trends. It labels each Pin with its trend title and preserves the site’s order. Open a public Pin to read its description when Pinterest provides one.

NuGet, Figshare, Zenodo, and TechCrunch send search terms to their own public search services. Opening a retained NuGet package reads its version-specific manifest description. Figshare and Zenodo show the exact public record description. TechCrunch uses its search feed and shows the matched public article text as a summary.

Apple Podcasts and Apple Podcasts中文内容 search shows in F4 and episodes in F5 through the US and China storefronts respectively. Opening a result shows the available Apple description as a summary. For 博客CMS公开API F5 native search, enter the public WordPress site URL, such as `https://wordpress.org/news/`. Opening a result reads the matching published post body when it is public.

Modrinth, GOG, and AniList F4 search their public catalogs by keyword. Opening a matching Modrinth project returns its published Markdown description. GOG and AniList return the provider's synopsis. Government Open Data F4 searches the UK CKAN catalog. F5 searches the exact public CKAN site you enter. Retained dataset results show the description from the matching catalog.

Confluence page search uses the connected Atlassian account and the exact cloud ID you select for F2. Search results keep the matching page excerpt. The source's F2 collection remains the signed-in account's watched pages.

SSRN collects eJournal and research series issues delivered to the connected GMX inbox. Enter `lsn` for the Legal Scholarship Network or `ern` for the Economics Research Network. Enable the chosen issues in SSRN and connect the mailbox receiving them. The reader matches the publisher’s sender and volume and issue subject, and returns the available message text. Author updates accept an SSRN numeric author ID, canonical profile URL, or official author RSS URL. Desktop reads the official RSS in its isolated browser and offers provider verification when SSRN requests it. [SSRN retired its rankings of papers, authors, and institutions](https://blog.ssrn.com/2026/07/15/ssrn-to-sunset-rankings-from-15th-july-2026/) on July 15, 2026.

SSRN F4 requires an exact dated quarterly issue URL from `blog.ssrn.com`. It reads that archived top-paper list in publisher order and returns title, author and list metadata summaries. The dated archive does not restore current rankings or supply paper bodies.

豆瓣FM F4 reads the native playlist chart; opening a ranked playlist returns its native description as a summary.

WeChat Public Account Articles and WeChat Public Account Subscriptions F2 share one authorized local WeChat source and collect recent delivered article cards. The optional Messages bundle is shipped disabled. Enable its native runtime, configure the private journal directory, local WeChat database root, and authorized accounts, and authorize the source through [Messages settings](../../experimental/client-ui-customize/README.md#use-this-package). To select a publisher in WeChat Public Account Articles F5, enter its exact `gh_` ID. The bundled runtime selects matching cards before paging. Older compatible runtimes look for matches in the latest three pages of received articles. Owners can search saved titles and summaries, and open a retained link for its public article text when WeChat serves it. An unavailable article page leaves the card summary available.

Xiaohongshu F6 reads the first pages of saved and viewed notes from the connected account. If Xiaohongshu has not enabled the browsing history tab for that account on the web, the feed reads saved notes.

The Host owner can enable automatic collection for a supported source, flow, and resource in the Feed panel. The storage domain saves subscriptions, the last successful snapshot, and the latest attempt status. Enabled subscriptions resume when Orsus starts. A refresh round reads subscriptions sequentially, then waits for `refreshIntervalMs`; stopping a subscription cancels its read. A failed attempt retains the previous snapshot and reports its failure separately. On Desktop, automatic collection also requires the shell to advertise the flow for background reads. A private browser snapshot is visible only while its verified account scope matches. Disconnecting or changing accounts can hide a saved snapshot. Removing its subscription deletes the saved copy.

The Host owner connects an issuer account through the provider’s consent page. The authorization broker keeps provider access tokens and refreshes them, and the Host saves its broker session through the configured credentials provider. If access expires, reconnect and finish the consent step. When the provider requires a resource as well as consent, select it before reading.

For an F2 subscription you configure in Orsus, choose a Slack or Teams channel, a sender in a connected mailbox, a shared Notion data source, or an authorized Drive item or folder. Automatic collection refreshes that selection under the connected account. Drive returns a bounded recent activity snapshot.

Gmail, Fastmail, iCloud Mail, Yahoo Mail, QQ, 126, 163, Mail.ru, Yandex, Sina, Tencent Enterprise Mail, Alibaba Enterprise Mail, and GMX use separate app-password connections. Enable IMAP where required. Gmail needs a personal account that permits app passwords. Fastmail needs a plan that supports IMAP. Enter the exact sender for F2 and F5. F6 reads flagged messages in the inbox. Google Alerts selects its fixed publisher address in the connected Gmail inbox. The Host retains readable text when the complete message fits the MIME read limit. Reads preserve read status and do not save attachments or load remote resources.

**Search this platform** sends the phrase to the connected inbox using [IMAP text search](https://www.rfc-editor.org/rfc/rfc3501.html#section-6.4.4), with the same sender, publisher, or flagged selection as the feed. It considers at most the newest 30 matches. A provider that rejects the requested text encoding returns a search failure. Opening a search result uses its retained text while the same mailbox grant remains active; oversized messages can have metadata only.

Outlook.com uses Microsoft consent for a personal mailbox. Select a sender for F2 and F5 or open F6 to read flagged mail. Platform search and exact message details use the same account. On Desktop, Proton Mail uses the saved Proton sign-in to read one exact sender in F2 or F5, or the native Starred folder in F6. It searches inbox metadata. The item links open Proton's web interface for message text.

Trustpilot F3 and F5 use a publisher seat to view recent public reviews and replies for a licensed Business Unit ID. Review views are not saved or sent to model tools.

To collect Google Scholar alerts, sign in to Gmail from the Desktop Feed panel with the first Gmail account in the browser session that receives the alerts. Orsus checks the exact Google Scholar sender and Gmail’s verification of the original message, then retains the subject, date and readable text of up to 20 messages from the first matching page. It omits links and attachments and leaves message read status unchanged. Choose GMX alerts for an existing connected GMX inbox. To read saved papers, sign in separately to Google Scholar in Desktop. The library read covers the first page of My library and verifies the account.

Connect a Mastodon instance by entering its HTTPS origin and authorizing read access. The instance must advertise S256 PKCE and the required collection scopes. The connected account can read its Home timeline and bookmarks with post text when supplied. Mastodon and ActivityPub instance search use the connected Mastodon site's search index and return public posts with text when the provider supplies it. Reconnect an existing account to grant `read:search` if the instance advertises it. The readers skip direct messages, sensitive posts, and posts carrying a content warning. Disconnect revokes the token before removing saved secrets.

Discourse platform search covers the selected installation. A category URL selects its installation for search. Pleroma and Akkoma platform search returns public posts known to the selected instance when it permits anonymous queries. Open a search result to read the exact post through that instance.

The Desktop shell keeps platform sign-in data in a persistent browser partition for each supported source. Choose **Sign in with browser** in Feed and sign in on the platform page. Use **Open sign-in again** when the platform rejects the session. **Log out** clears that source’s browser session. Desktop-only reads require the Desktop shell.

Generic saved usernames and passwords do not establish a platform session. Private collection, search, and item reads require the matching provider’s verified account identity. `platformConnections()` lists legacy saved credentials for cleanup only; `disconnectPlatformAccount()` removes them. `connectPlatformAccount()` remains callable but returns `unavailable` for valid input and does not save credentials. Use the platform browser sign-in, issuer authorization, or verified mailbox connection instead.

PubMed accepts a topic query and retrieves matching publications in descending publication-date order. The Host searches for up to 20 PMIDs, then retrieves their document summaries. Requests from this collector are paced to respect NCBI’s keyless limit of three per second. If the upstream search service is unavailable, the read returns a failed result. On Desktop, opening a PubMed item returns attributed CC BY article text from the NCBI archive when available, or the published abstract. PMLR lists proceedings volumes, Crossref lists recently updated DOI records, and medRxiv lists preprints. Market rankings cover CoinGecko trending coins, Binance USDT pairs by 24-hour quote volume, and DefiLlama chains by TVL. Developer update lists cover crates.io packages and VS Code extensions.

PubMed F4 preserves the order of the homepage Trending Articles list, which reflects recent increases in activity. The Host can read the published abstract for the retained PMID. Nature News F4 shows the Nature Index news articles with the most views over the past 28 days. Opening a retained item shows the publisher summary when available. Academic Conference CFP F4 lists upcoming submissions by CCF venue grade and then by the published local submission deadline. On Desktop, DBLP F4 shows its Most prolific authors list, including tied authors and their indexed publication counts.

Semantic Scholar F4 shows the current UTC publication year across topics, ordered by cumulative citation count. Zenodo F4 ranks records by unique views across all versions. Figshare F4 shows the statistics service’s most-viewed unaffiliated articles by default. Select `all-public` to read the views ranking from the public article index, including institutional repositories.

On Desktop, ACL Anthology uses the search on its own website. bioRxiv, medRxiv, and ACM Digital Library use their publication search pages in an anonymous browser. ACL Anthology and the preprint servers return the published abstract when available. The preprint detail reader checks the retained version. ACM returns public article text when it is displayed in HTML, or the published abstract. OSF searches public preprint titles in F4 and public project titles in F5. Opening an OSF result shows the preprint abstract or project description, with project metadata when the description is empty. OpenML searches active public dataset names and opens the exact version’s description. F4 follows the dataset directory’s descending run counts. In F5, enter a dataset ID or its OpenML URL, such as `https://www.openml.org/d/61`, to read up to 20 public versions with the same exact name, newest version first.

OpenReview F4 reads the annual TMLR Outstanding Certification winners and opens their published OpenReview abstracts. ACM Digital Library F4 reads the two ACM SIGCOMM 2026 Best Paper co-winners and opens the official conference abstract for each ACM DOI. For university laboratory notices F4, enter an official Wyss Institute annual review URL such as `https://wyss.harvard.edu/news/a-year-in-review-2025/`. Orsus collects the review’s Most-read stories in publication order and opens the original lab announcements.

In Desktop, the Product Hunt store discovery F4 reader uses the first page of Product Hunt’s all-time E-Commerce board and retains the listed position and product card summary. If Product Hunt requests browser verification, the Feed panel can open the E-Commerce topic for verification.

The Host configuration defaults to a 10-second timeout, 2 MiB response limit, 30 items, and a 60-second refresh interval. Concurrent reads of the same fixed public source and flow share a request. The collector reuses its result during the refresh interval.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

**Resident duty reader.** `createDutySubscriptionReader({ visible })` exposes the owner's enabled saved subscriptions to the duty feed source: `owns(ref)` is true only for an enabled subscription with the same source, flow and resource, and `read(ref)` returns the latest snapshot items with a URL (`<source>#<id>` when the publisher gave none), a summary or excerpt, and the publication time (the snapshot time when missing). The items are untrusted publisher content; the duty source clusters and admits them.

The host selects registered public routes and parses bounded RSS 1.0, RSS 2.0, Atom, JSON Feed, and platform API responses. Feed parsing uses Feedsmith and decodes XML entities in item text and links. The route registry identifies the endpoint for each supported flow. For a federated source or protocol with many publishers, a bundled route reads its chosen instance or publisher. For example, GitHub Releases defaults to the Node.js repository and can read another selected GitHub repository and Lemmy reads the public lemmy.world instance. See [source](src/index.ts) for configuration and collection behavior.

A fixed route may read several provider documents using an explicit HTTPS origin allowlist and a shared request budget. Each request rejects redirects and uses the Host byte limit and deadline. Fixed requests honor a provider’s rate-limit delay across feed reads, search, and detail requests to that origin. A fixed public GET may opt in to a single alternate-family retry after a direct connection reset. The retry keeps the HTTPS hostname and uses validated public addresses.

Hugging Face repository discussions accept `owner/repo` for a model or `model:`, `dataset:`, or `space:` followed by a repository name. The Daily Papers source reads the public community selection, accepts a submitter username for author updates, and returns full Markdown when Hugging Face has a paper conversion. Papers with Code reads the [paperswithcode.co](https://paperswithcode.co) service rebuilt and maintained by Hugging Face. Author updates accept an exact name, catalog ID, or `@HF-username`. To read Following, sign in to the new service in Desktop. The connection starts with that account’s follows. Figshare publication updates use the official OAI-PMH portal for unaffiliated records. They sort the recent records by publication date.

Local subscriptions accept a GitHub Releases `owner/repo`, an arXiv category such as `cs.AI`, or a Crossref or ScienceDirect ISSN. Proceedings selectors accept an ACL Anthology volume such as `2026.acl-demo` or an author such as `person:graham-neubig`, a CVF conference and workshop or date such as `CVPR2025/MAI`, a PMLR volume such as `v258`, or a NeurIPS archive path after `/paper_files/paper/`. For example, the NeurIPS selector `2025` opens the Creative AI volume. Larger volumes and conference days are subject to the configured response byte limit. Each item displays the selected subscription scope.

Git提交Release Atom native F2 search accepts `repo:owner/name terms` for public GitHub commit messages. Exact commit reads return a message summary; patches, release-note search, and private repositories are outside this operation. The default arXiv AI updates use the recent-submission API when the daily RSS has no announcements. Jianshu retains provider excerpts when full article access is unavailable.

For GitHub F3, enter `owner/repository` for public issues and pull requests, or append `/discussions` for the native discussion board. For GitLab F3, enter a public `group/project` for issues and merge requests or paste an exact issue, work item, or merge request URL for its public comments. GitLab F5 reads default-branch commits from a project selection or published releases when the selection ends in `/-/releases`. Replicate F2 and F5 accept `owner/model` or its model URL to collect published versions. Scholar Inbox F5 accepts an exact author name and can narrow it with `#author-id`.

Scholar Inbox reads the current personalized digest, the most-read papers over the past week in the account’s categories, and papers from up to five selected collections. With an active email subscription, F2 reads papers above the recommendation cutoff in the current digest and includes the configured delivery weekdays. Sign in through the Desktop Feed panel to collect these streams. Scholar Inbox offers public title search and abstract summaries. Crossref accepts an exact DOI in search and reads the member-deposited abstract when available. In Desktop, ResearchGate reads answers to one selected public question and publications on one selected public researcher profile. For ResearchGate F4, enter a journal’s public profile URL or its slug with ISSN, such as `Scientific-Reports-2045-2322`, to read its **Top-read articles** ranking for the past 30 days. For F2, sign in and enter one followed researcher, question, or journal HTTPS URL. Orsus verifies that exact relationship in the account’s native Following list, following its next-page links when needed, then reads the selected resource’s displayed updates. The Saved flow reads the current account’s saved publications. Sign in to Civitai in Desktop to read the Featured Models pool that Civitai supplies to Home. The site applies display preferences when it renders its Home cards. Open a retained model to read its published description.

The F-Droid rankings show one-year download counts and the report date from the mirror statistics that supply the Android client’s Most downloaded selection. Springer Nature Link displays its homepage Trending research articles. For ScienceDirect, enter the journal slug or its full ScienceDirect journal URL to collect articles from that journal’s Most downloaded tab, covering the past 90 days. Enter `keai:ai-open` or `keai:natural-hazards-research` to read the corresponding journal’s download ranking and available previews from its co-publisher KeAi. The KeAi ranking window is unspecified. Desktop reads Roboflow Universe’s editorial Featured Projects and its daily all-task project rankings in an isolated guest browser. For an Orsus subscription, enter a contributor workspace slug or its public profile URL to read the projects on that profile. For a public project-version subscription in Desktop, enter its Universe project URL to collect the published version list and open the selected version’s summary. The connected Roboflow account also accepts `workspace/project` and can read authorized private project versions.

For ActivityPub, enter an HTTPS actor URL or a handle in the form `@name@host`. Handle lookup uses WebFinger and accepts a same-origin actor link. The collector reads the actor document, its same-origin outbox, and the first page when needed. It returns the actor’s listed public creations from that page and does not fetch linked posts or later pages. Instances must allow anonymous ActivityPub requests.

The internal `collection` subpath shares bounded snapshot retention and item references with the Desktop shell. The internal `desktop-provider` subpath carries validated read requests between the Desktop Host and shell. The shell can advertise public verification and account sign-in for separate flows on the same source. The internal `legacy-flow-exclusions` subpath applies the same filter to Host and Desktop registries when a legacy adapter serves a different dataset.

[Snapshot retention](tests/collection.spec.ts), [Desktop request validation](tests/desktop-provider.spec.ts), and [registry exclusions](tests/legacy-flow-exclusions.spec.ts) have focused tests.

</details>

-----

<a id="model-experience"></a>
## Model Experience

### Feed search and reading

#### What the model sees

When agent tools and the owner-authorization services are mounted, `canti_feed_search` returns bounded item metadata and `canti_feed_read` returns the selected body, summary, or unavailable result. These tools require an owner-authored conversation. Approval for protected content applies only to the accounts selected when the owner was asked. The collector checks the accounts and conversation again before returning the result. The feed tools are registered for every Agent except one running the `minimal` preset; the choice follows the Session's current preset.

#### Token effect

Tool descriptions add schema tokens when available. A call adds the selected result within the configured item and byte limits.

#### KV Cache effect

Collection and UI reads add no feed content to the request prefix. Tool results enter the conversation history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

The catalog and collection availability are separate.

- Catalog entries can remain unavailable for a given flow. Collection requires an adapter for that dataset and any applicable resource, platform permission, or account session.
- Native search and native detail depend on the provider adapter. Collected search covers retained snapshots, with coverage limited by each flow’s collection window. A retained summary can be the only readable content. Public article extraction covers the GitLab, WordPress.com, and Hugging Face blogs and the official note.com announcements. It returns text visible to anonymous readers.
- Misskey recommendations read the signed-in Explore poll recommendations page: up to 20 public local poll notes by other users that the account has not voted on, excluding channels. This is separate from its [standard timelines](https://misskey-hub.net/en/docs/for-users/features/timeline/), which do not supply a general personalized post feed. The [Pleroma trends compatibility route](https://docs.pleroma.social/backend/development/API/differences_in_mastoapi_responses/#trends) returns an empty array, and the bundled Akkoma instance has no trending posts endpoint.
- CVF Open Access and PMLR expose selected proceedings and paper abstracts. Native site-wide search is unavailable for these archives. IEEE Xplore supports public publication search. ScienceDirect has no integrated anonymous publication search or item reader. Publisher verification can interrupt anonymous Desktop searches.
- Network errors, refused redirects, oversized responses, and parsing failures return a failed result.
- Native developer queries use the provider’s supported scope. PyPI accepts an exact project name or `project==version`. Homebrew accepts an exact core formula name. SourceForge accepts an exact project short name. GitHub Releases accepts `owner/repository` with an optional space followed by a release tag. GitHub Trending accepts a programming-language slug and an optional period, or one of `daily`, `weekly`, and `monthly` on its own. Bitbucket searches for `workspace/repository-name` within the selected public workspace. For Bitbucket F4, enter `workspace/repository` to collect its most discussed merged pull requests in the provider’s comment-count order. Opening a retained pull request shows its description when Bitbucket publishes one. Hugging Face searches model names by default and accepts the `dataset:` and `space:` prefixes to select the corresponding catalogs. GitHub REST requests share the provider’s anonymous rate limits.
- Developer detail reads can return the current README, description, or release notes, depending on the item. AUR, Homebrew formulae, and SourceForge projects return a metadata summary.
- ModelScope ranks public models by download count. GitLab ranks public GitLab.com projects by cumulative stars. PyPI ranks projects by downloads in the previous calendar month using ClickHouse's public ClickPy dataset and reads descriptions from PyPI. npm popularity uses jsDelivr CDN requests over the past 30 days. npm keyword searches and package descriptions use the npm registry.
- Subscribe to a selected Figshare collection by its numeric ID or a Zenodo community by its identifier. Figshare keeps the article links supplied by the publisher, including institutional Figshare links.
- Replicate account follows and notifications remain unavailable.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The opt-in live test reads each registered public route, searches its retained snapshot, and opens a retained item. Results depend on upstream availability.

```sh
ORSUS_TEST_PUBLIC_FEEDS=1 pnpm exec vitest run --config vitest.e2e.config.ts packages/workspace/feed-collector/tests/public-feeds.e2e.ts
```

</details>
