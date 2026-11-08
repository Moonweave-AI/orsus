---
kind: upgrade-guide
description: "所选信息流需要显式资源，保存的标的读取取代组合目录标识。"
---

# 指定范围的信息流订阅需要选择资源

[English](guide.md) | 中文

## 变更

所选信息流需要指定社区、作者、仓库、发布方或雇主资源。Product Hunt 和 ResearchGate F2 选择一个已核验的关注对象，不再聚合预设子集。Investing.com F6 返回带保存关系标识的标的，取代组合目录。腾讯自选股 F2/F6 读取所选分组保存的证券与行情。

## 迁移

1. 重新创建 V2EX F3、DEV F3 和 DEV F5 订阅，分别输入 `python` 等节点名、`rust` 等标签和 `ben` 等作者用户名。NodeBB F3 输入 `https://community.nodebb.org/` 等 HTTPS 实例网址，2chan Futaba F3 输入 `https://dat.2chan.net/v/` 等版面网址。
2. GitHub 和 GitLab 的 F3 需要选择仓库。GitLab F5 需要选择项目或项目的发布页。Replicate F5 需要选择模型，Scholar Inbox F5 需要输入作者姓名。
3. 少数派 F5 请选择作者，可输入 `ee0vj778` 等作者标识或 `https://sspai.com/u/ee0vj778/posts`。雷峰网 F4 请选择栏目，可输入 `industrynews` 等栏目标识或 `https://www.leiphone.com/category/industrynews`。
4. 博客CMS公开API 的 F2 或 F5 请输入公开 HTTPS 站点、作者页或订阅源网址。对于 `https://ghost.org/changelog/` 和 `https://wordpress.org/news/` 等页面，采集器使用该页面声明的同源订阅源。支持的资源格式见[采集器参考](../../../../packages/workspace/feed-collector/README.zh.md#use-this-package)。
5. Bangumi 的 F3 使用 `https://bgm.tv/group/boring/forum` 等小组网址，AniList 使用 `https://anilist.co/anime/1/Cowboy-Bebop/` 等作品网址，Game Jolt 使用 `https://gamejolt.com/c/fnaf/creations` 等社区网址，Goodreads 使用 `https://www.goodreads.com/group/show/220-goodreads-librarians-group` 等小组网址。HackerOne 公开披露的 F3 使用平台显示的确切项目名，例如 `WordPress`。
6. Bluesky F3 请输入 `https://bsky.app/profile/bsky.app/feed/whats-hot` 等自定义信息流网址，或对应生成器的 AT URI。Nostr F2 请输入要读取其关注动态的账号公钥，支持十六进制和 `npub` 格式。
7. 智联招聘、猎聘和脉脉招聘的 F5 请输入所选公司的公开网址或标识，例如分别输入 `CZ120160390`、`2174886` 或 `aA2Q8lMS`。
8. 重新创建 Desktop Product Hunt F2 订阅，指定一个已关注创作者或发布标签的网址。重新创建 ResearchGate F2 订阅，指定一个已关注研究者、问题或期刊的网址。各选择都必须在已连接账号的原生关注名单中核验。
9. 在对应中英文来源刷新 Investing.com F6，使用返回的 `portfolio:<portfolioId>:<instrumentId>` 引用；旧目录标识不再标识标的。
10. 腾讯自选股 F2/F6 可输入 `9` 等正整数分组 ID，也可留空以使用页面当前分组。以返回的 `stock:<group>:<symbol>` 条目引用替换仅表示目录的引用。
11. 读取信息流并打开匹配的已保存条目，核对选择。API 调用者通过 `feeds/catalog` 发现选择器，并通过 `feeds/readInput` 采集。
