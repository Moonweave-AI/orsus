---
kind: upgrade-guide
description: "Feed reads follow their advertised dataset and current account; Douban FM playlist descriptions are summaries."
---

# Feed reads follow the advertised dataset and account

English | [中文](guide.zh.md)

## Change

Fantia F5 takes a numeric fanclub ID. Updates carries chronological feeds formerly under Popular. Other affected flows: [legacy exclusion registry](../../../../packages/workspace/feed-collector/src/legacy-flow-exclusions.ts).

Douban F5 reads public-account reviews selected by ID or handle. 豆瓣FM F5 playlist descriptions set `content.kind` to `summary` instead of `full`.

Tencent Video F5 requires a creator or series ID and iQiyi F5 requires a creator ID. Toutiao F5 now requires a selected public profile token and reads that author’s posts.

Desktop’s Dongchedi search now finds articles and videos after sign-in. Open content from the retained result. Vehicle catalog search has been removed.

Connection changes or upgrades can hide account snapshots. Manual reads and native search have bounded in-memory retention. Subscriptions retain their last successful snapshot and latest refresh status. Broker upgrades expire pending issuer authorizations.

ResearchGate reads selected public answers and author publications, visible followed researchers’ papers and questions’ answers, and saved publications. Popular is unavailable. GOG F2 reads Dreamlist notifications for followed games. GOG, OpenXLab dataset favorites, and Pixiv require Desktop account verification.

Product Hunt F2 returns followed makers’ and tags’ launches. Scholar Inbox F2 returns current digest recommendations for active email subscriptions.

Hugging Face rebuilt the Papers with Code service. For Following, sign in from Desktop and follow authors at [paperswithcode.co](https://paperswithcode.co).

Yahoo Finance F5 now accepts Yahoo Taiwan stock symbols such as `2330.TW` and reads their official news RSS. The former US ticker RSS endpoint is unavailable.

Xiaohongshu F6 subscriptions now include browsing history when available. Bilibili F6 now defaults to Favorites, including existing subscriptions without a resource.

Brunchstory F1 now reads homepage recommendations. Recreate keyword subscriptions with an empty resource. Existing Mixcloud and Apple Podcasts F2 subscriptions now return the selected creator’s mixes or show’s episodes.

Wellfound F2 replaces saved-search settings with first-page matches from enabled alerts. Bandcamp F2 now returns releases only.

LinkedIn Jobs F2 reads recent postings from one followed company.

## Migration

1. Replace unavailable subscriptions in Feed. For Bilibili, select **Watch history** and enable automatic collection. For Douban F5, enter the profile URL’s account segment. Find Tencent Video, iQiyi, and Toutiao F5 selectors in the [collector reference](../../../../packages/workspace/feed-collector/README.md#use-this-package).
2. Search snapshots or use native search, then open the item reference. Web hits have `origin: "web"` and omit `flow`. Handle `summary` for 豆瓣FM F5; confirm its description is not labeled `full`.
3. When Feed requests authorization, reconnect and refresh to restore searchable items. Disable Xiaohongshu F6 to stop collecting browsing history. Remove a subscription to delete its snapshot.
4. Before exposing `feeds/catalog` actions, check `available`, `inputFlows`, `accountFlows`, and `capabilities`. See the [collector reference](../../../../packages/workspace/feed-collector/README.md) for Host and Desktop routes.
5. Enable alerts for saved searches in Wellfound Jobs. Refresh Wellfound F2 and open a matching posting. Refresh Bandcamp F2 for releases.
6. For LinkedIn Jobs F2, connect in Desktop and enter a followed company’s ID and slug, such as `1035/microsoft`.
