---
kind: reference
title: macOS 微信授权辅助程序
description: 显式调试器授权与只读 WCDB 文本采集。
---

# macOS 微信授权辅助程序

[English](README.md) | 中文

授权辅助程序将 LLDB 附加到用户已授权的微信进程，在登录期间等待 32 字节 PBKDF 口令，通过数据库页 HMAC 验证派生密钥，并将有效密钥存入当前用户的钥匙串。程序只输出计数和失败代码，不修改应用签名或自动登录。调试器由本次调用拥有；清理不会终止其他调试器。

明确授权调试器后，运行 `python3 authorize_wechat.py --root <absolute-db_storage> --pid <authorized-debug-process> --timeout <seconds>`，并在捕获等待期间通过客户端重新登录。超时表示失败，不表示收件箱为空。成功捕获输出 `authorized_database_salts=<count>`，不创建明文密钥文件。

Rust `wechat-scan` 工作进程以非交互方式读取已有钥匙串凭据，仅打开来源数据库及其 WAL 文件的隔离副本。[原生运行时](../../service-rs/README.zh.md) 负责持续采集、历史任务、目标存储和扫描失败处理。密钥获取独立于周期采集；凭据不可用时不会自动启动此调试器辅助程序。

原生凭据服务名称为 `Cantilune.Messages.WeChat`；条目账号由规范化来源根目录的 SHA-256 和数据库盐组成。改变根目录需要重新授权。来源读取不会重新加密或检查点写入原数据库。不同应用访问凭据时可能需要系统钥匙串提示。

如果钥匙串已信任某个 Apple Python 宿主读取所需的来源条目，Rust 扫描器可以在该进程内运行。在原生 crate 中执行 `cargo rustc --locked --lib --features wechat-hosted-reader --crate-type cdylib` 构建动态库。运行 `prepare_hosted_wechat_reader.py --host <absolute-python-executable> --library <absolute-dylib> --output <private-launcher-path>` 生成启动器及其 SHA-256，将两者配置为来源读取器。把启动器与动态库保存在私有目录。启动器校验动态库摘要，执行一次非交互扫描并输出常规分帧数据流。来源凭据由进程直接从钥匙串读取。

准备独立调试副本前，保留未经修改且签名验证通过的应用备份。退出调试副本并启动原版即可返回签名应用。系统开发者调试属于独立权限，可通过管理员授权运行 `DevToolsSecurity -disable` 关闭。

从仓库根目录运行 `python3 -m unittest discover -s packages/experimental/messages/native/macos -p 'test_*.py'` 执行合成测试。测试验证存储凭据前的页认证，以及错误密钥和损坏页的拒绝行为；它们不能证明真实客户端采集成功。
