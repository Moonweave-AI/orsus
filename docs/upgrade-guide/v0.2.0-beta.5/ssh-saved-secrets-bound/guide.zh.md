---
kind: upgrade-guide
description: "已保存的 SSH 密钥信息现在只用于保存时的配置与登录身份，调用方也不能再指定凭据库条目。"
---

# 登录信息改变后重新输入 SSH 密码

[English](guide.md) | 中文

## 变更

过去，SSH 配置或请求可以在 `credentialRef` 中指定任意凭据库条目。现在由 Orsus 自己命名条目，并绑定到配置、主机、端口、用户、登录方式，口令还绑定密钥文件。其中任一项改变后需要重新输入。带 `credentialRef` 的请求以 `ssh-profiles/secret-reference-refused` 拒绝，配置视图也不再包含它。Orsus 此前为单个配置写入的条目会自动绑定；手工命名或多个配置共用的条目会从配置中移除。

配置视图新增 `remembered`、`setup` 和 `limit`；`upsertProfile` 接受 `remember`；临时请求接受 `secretOf` 和 `authMethod`；`testConnection` 可能返回 `hostKey`，并接受 `trustFingerprint`。

## 迁移

1. 从每个对 `sshProfiles` Remote 服务的调用中删除 `credentialRef`。改为发送 `secret`；加 `remember: false` 则只保存在内存中。
2. 临时请求要复用已保存的密钥信息时，发送带该配置的 `secretOf`，且服务器、登录身份和密钥文件相同。
3. 打开每个 SSH 配置，在 Orsus 显示未保存处输入密码或口令。
4. 用 `testConnection` 验证。
