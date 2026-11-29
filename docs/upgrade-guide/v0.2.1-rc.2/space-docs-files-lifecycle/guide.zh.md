---
kind: upgrade-guide
description: "Space SDK 与远程接口变更：新增 quote 与 databaseView 块，空间列表含 memberCounts，重名空间被拒绝，sweepTrash 签名改变。"
---

# Space 文档新增引用块与数据库视图块，空间生命周期更严格

[English](guide.md) | 中文

## 变更

- `ProseBlock` 新增 `quote` 与 `databaseView` 块类型。对块类型做穷尽 switch 的读取方必须处理这两种。
- `SpaceListValue` 新增 `memberCounts`，列表使用方无需额外调用即可获得成员数。
- `createSpace` 与重命名现在拒绝已被其他空间使用的名称，返回 `space/duplicate-name` 错误。
- `sweepTrash` 的保留期来自新增的回收站保留期 Config 字段，不再由调用方传参。
- 重命名或移动项目文件时，`space/changed` 携带原因 `project-file-renamed` 以及新旧路径。

持久化的 Space 数据仍在存储域 `space` 版本 2：页面新增的 `template` 标志默认为 false，`access_requests` 表为增量添加，无需数据迁移。

## 迁移

1. 在所有对 `ProseBlock['type']` 的 `switch` 中加入 `quote` 与 `databaseView` 分支，或落入有文档说明的默认分支。
2. 从 `SpaceListValue.memberCounts` 读取成员数，不再逐空间统计成员。
3. 在报告 `createSpace` 或重命名错误的位置处理 `space/duplicate-name`。
4. 删除 `sweepTrash` 调用中的保留期参数；如不需要 30 天，在 `cordis.yml` 设置回收站保留期字段。
5. 缓存项目路径的 `space/changed` 监听器需处理 `project-file-renamed`，并按载荷中的新旧路径更新已打开路径。
6. 运行 `pnpm run typecheck`，确认没有使用方仍依赖旧签名。
