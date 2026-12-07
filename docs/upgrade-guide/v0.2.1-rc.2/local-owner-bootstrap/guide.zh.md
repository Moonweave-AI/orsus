---
kind: upgrade-guide
description: "仅限回环的 Host 加载 Space 对等认证插件后，会为没有人类所有者的空间自动添加一个本机所有者成员。"
---

# 自动添加本机所有者成员

[English](guide.md) | 中文

## 变更

在不接受任何远程权限、且 Web 服务器（若有）绑定在回环地址的 Host 上，加载 `@moonweaveai/cantilune-experimental-space-peer-auth` 现在会写入 Space 数据。当所选空间没有活跃的人类所有者成员时，Host 会添加一个以桌面用户命名的 `local-user` 所有者成员（平台未报告名称时为 `Owner`），并写入一条操作者为 `local-owner-bootstrap` 的活动记录。此后组织页面无需 Space 登录即可打开。

当 `localOwner.enabled` 或新增的 `localOwner.bootstrap` 为 false、存在多个活跃空间且未设置 `localOwner.spaceId`、空间已归档、或空间已有人类所有者时，Host 不会添加成员。所有者绑定本身现在还要求 Web 服务器绑定在回环地址；绑定到局域网地址且 `trustedHosts` 为空的 Host 不再绑定。

## 迁移

1. 若要让某个空间不自动获得所有者，请在插件 `config` 中设置 `localOwner.bootstrap: false`。
2. 若之后自行添加所有者成员，绑定会在存在两个人类所有者期间结束，因为两个所有者使选择产生歧义。请移除自动添加的成员，或固定 `localOwner.principalId` 与 `localOwner.spaceId`。
3. 请把本机 Host 的任何已认证 API 凭据视为该空间的所有者访问权限。
