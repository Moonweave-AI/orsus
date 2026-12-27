---
kind: upgrade-guide
description: "没有代理环境变量时，宿主现在在运行期间跟随操作系统代理，包括 SOCKS 和 PAC。"
---

# 检查宿主使用哪个代理

[English](guide.md) | 中文

## 变更

过去，`orsus` 只在启动时读取一次系统的 HTTP(S) 代理。现在，在未设置 `HTTP_PROXY`、`HTTPS_PROXY` 和 `ALL_PROXY` 时，宿主请求跟随 macOS、Windows 或 GNOME 的当前设置，包括 SOCKS5 和只指定一个代理的 PAC 文件。需要执行脚本的 PAC 文件使请求直连。桌面端更新检查同样跟随系统代理。

## 迁移

1. 若要固定路径，设置 `HTTPS_PROXY`、`HTTP_PROXY` 和 `NO_PROXY`；环境变量指定的代理不会被替换。
2. 若要忽略系统代理，设置 `ORSUS_DISABLE_SYSTEM_PROXY=1`。
3. 发送一次模型请求后查看代理访问日志进行验证。
