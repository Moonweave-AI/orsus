---
kind: upgrade-guide
description: "Selected Feed flows require explicit resources, and saved instrument reads replace portfolio directory identities."
---

# Feed subscriptions require a resource for selected streams

English | [中文](guide.zh.md)

## Change

Selected Feed flows require a community, author, repository, publisher, or employer resource. Product Hunt and ResearchGate F2 now select one verified follow instead of aggregating a preset subset. Investing.com F6 returns saved instruments with membership IDs instead of portfolio directories. 腾讯自选股 F2/F6 read the selected group’s saved securities and quotes.

## Migration

1. Recreate V2EX F3 with a node such as `python`, DEV F3 with a tag such as `rust`, and DEV F5 with an author such as `ben`. Use an HTTPS installation URL such as `https://community.nodebb.org/` for NodeBB F3, or a board URL such as `https://dat.2chan.net/v/` for 2chan Futaba F3.
2. Select a repository for GitHub and GitLab F3. For GitLab F5, enter a project or its Releases page. Enter a model for Replicate F5 and an author name for Scholar Inbox F5.
3. Select an author for 少数派 F5 using an identifier such as `ee0vj778` or `https://sspai.com/u/ee0vj778/posts`. Select a category for 雷峰网 F4 using an identifier such as `industrynews` or `https://www.leiphone.com/category/industrynews`.
4. For 博客CMS公开API F2 or F5, enter a public HTTPS site, author page, or feed URL. For a page such as `https://ghost.org/changelog/` or `https://wordpress.org/news/`, the collector uses the same-origin feed advertised by that page. See the [collector reference](../../../../packages/workspace/feed-collector/README.md#use-this-package) for supported resource formats.
5. For F3, use a group URL such as `https://bgm.tv/group/boring/forum` for Bangumi, a title URL such as `https://anilist.co/anime/1/Cowboy-Bebop/` for AniList, a community URL such as `https://gamejolt.com/c/fnaf/creations` for Game Jolt, or a group URL such as `https://www.goodreads.com/group/show/220-goodreads-librarians-group` for Goodreads. For HackerOne public disclosures F3, enter the program name exactly as shown by HackerOne, such as `WordPress`.
6. For Bluesky F3, enter a custom feed URL such as `https://bsky.app/profile/bsky.app/feed/whats-hot` or its generator AT URI. For Nostr F2, enter the public hex key or `npub` of the profile whose Following feed you want to collect.
7. For 智联招聘, 猎聘, and 脉脉招聘 F5, use the selected employer's public company URL or its identifier, such as `CZ120160390`, `2174886`, or `aA2Q8lMS`, respectively.
8. Recreate Desktop Product Hunt F2 subscriptions with one followed maker or launch-tag URL. Recreate ResearchGate F2 subscriptions with one followed researcher, question, or journal URL. Each selection must be verified in the connected account’s native followed list.
9. Refresh Investing.com F6 on the matching English or Chinese source. Use the returned `portfolio:<portfolioId>:<instrumentId>` references; old directory-only IDs no longer identify instruments.
10. For 腾讯自选股 F2/F6, enter a positive numeric group ID such as `9`, or leave it blank to keep the page’s current group. Replace directory-only references with returned `stock:<group>:<symbol>` item references.
11. Read the flow and open a matching saved item to verify the selection. API callers discover selectors through `feeds/catalog` and collect through `feeds/readInput`.
