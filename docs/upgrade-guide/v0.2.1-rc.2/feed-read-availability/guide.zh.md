---
kind: upgrade-guide
description: "信息流遵循公布的数据集与当前账号范围；豆瓣FM 歌单描述以摘要返回。"
---

# 信息流读取遵循公布的数据集与账号范围

[English](guide.md) | 中文

## 变更

Fantia F5 需要数字粉丝俱乐部编号。更新流提供原先归入热门的按时间排序内容。其他受影响的信息流见[旧路由排除规则](../../../../packages/workspace/feed-collector/src/legacy-flow-exclusions.ts)。

豆瓣 F5 读取以 ID 或用户名选定的公开账号所发表的评论。豆瓣FM F5 的歌单描述将 `content.kind` 设为 `summary`，不再标记为 `full`。

腾讯视频 F5 需要创作者或剧集 ID，爱奇艺 F5 需要创作者 ID。今日头条 F5 现在需要指定公开主页的标识，并读取该作者发布的内容。

Desktop 的懂车帝搜索在登录后查找文章和视频。从保留的结果打开内容。旧车型目录搜索已移除。

连接变化或升级可能隐藏账号快照。手动读取和原生搜索结果在内存中有界保留。订阅保留最近一次成功快照和最新刷新状态。代理升级时，待完成的发行方授权过期。

ResearchGate 读取指定公开回答和作者论文、关注列表中可见研究者的论文和问题的回答，以及收藏的论文。热门流不可用。GOG F2 读取所关注游戏的 Dreamlist 通知。GOG、OpenXLab 数据集收藏和 Pixiv 需要在 Desktop 核验账号。

Product Hunt F2 返回已关注创作者和标签下的发布。Scholar Inbox F2 在邮件订阅启用时返回当前摘要中的推荐论文。

Hugging Face 重建了 Papers with Code 服务。若要读取关注流，请在 Desktop 登录并关注 [paperswithcode.co](https://paperswithcode.co) 上的作者。

Yahoo Finance F5 现接受 `2330.TW` 等 Yahoo 台湾股票代码，读取官方个股新闻 RSS。旧版美国股票 RSS 端点已不可用。

小红书 F6 订阅现在也会采集可用的浏览记录。Bilibili F6 默认读取收藏，未指定资源的现有订阅也使用此默认值。

Brunchstory F1 现读取首页推荐。请重新创建关键词订阅，并留空资源输入项。现有 Mixcloud 和 Apple Podcasts F2 订阅刷新后显示所选创作者的音频或节目的单集。

Wellfound F2 改为返回已启用提醒的保存搜索所匹配的首屏职位，原先显示的是搜索设置。Bandcamp F2 现只返回音乐发行。

LinkedIn Jobs F2 读取一家已关注公司的近期职位。

## 迁移

1. 在信息流中替换不可用的订阅。Bilibili 请选择**观看历史**并启用自动采集。豆瓣 F5 使用主页 URL 中的账号标识。腾讯视频、爱奇艺和今日头条 F5 的输入项见[采集器参考](../../../../packages/workspace/feed-collector/README.zh.md#use-this-package)。
2. 搜索快照或使用原生搜索，再打开条目引用。网页结果带有 `origin: "web"`，不含 `flow`。豆瓣FM F5 的消费者需处理 `summary`，并确认歌单描述不再标记为 `full`。
3. 信息流要求授权时，重新连接并刷新，以恢复可搜索条目。停用小红书 F6 可停止采集浏览记录。移除订阅会删除其快照。
4. `feeds/catalog` 的消费者在提供相应操作前应检查 `available`、`inputFlows`、`accountFlows` 和 `capabilities`。主机和 Desktop 的读取方式见[采集器参考](../../../../packages/workspace/feed-collector/README.zh.md)。
5. 在 Wellfound 职位页为保存的搜索启用提醒。刷新 Wellfound F2 并打开一条匹配的职位。刷新 Bandcamp F2 查看音乐发行。
6. 使用 LinkedIn Jobs F2 时，在桌面版连接账号，输入已关注公司的 ID 和简称，例如 `1035/microsoft`。
