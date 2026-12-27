---
kind: upgrade-guide
description: "Windows 和 Linux 上的电脑操作现在报告具体错误码，不再一律是 PERMISSION_DENIED。"
---

# 处理新的电脑操作错误码

[English](guide.md) | 中文

## 变更

过去，Windows 上的锁屏、管理员窗口、焦点移动等状态都以 `PERMISSION_DENIED` 失败。现在 Windows 不再抛出它；它只用于缺少 macOS 权限。新的主机屏幕错误码为 `SCREEN_LOCKED`、`LOCK_STATE_UNKNOWN`、`CAPTURE_UNSUPPORTED`、`TARGET_ELEVATED`、`TARGET_UNVERIFIED`、`WINDOW_CHANGED`、`NO_WINDOW_AT_TARGET`、`FOCUS_MOVED`、`INPUT_PARTIAL`、`SHARING_DECLINED`、`HELPER_UNAVAILABLE` 和 `HELPER_TIMEOUT`。`checkPermissions()` 可能附带 `problem`（`code`、`message`、`stopsCapture`）。桌面视图状态新增 `HOST_SCREEN_LOCKED`、`HOST_SCREEN_LOCK_UNKNOWN`、`HOST_SCREEN_NO_DISPLAY`、`HOST_SCREEN_UNSUPPORTED`、`HOST_SCREEN_SHARING_DECLINED`、`HOST_SCREEN_HELPER_UNAVAILABLE` 和 `HOST_SCREEN_HELPER_TIMEOUT`。

## 迁移

1. 判断主机屏幕 `PERMISSION_DENIED` 或 `HELPER_CRASHED` 的程序：处理上述错误码，并把未知错误码当作失败。
2. 在请人授权之前先读取 `HostScreenPermissions.problem`。
3. 捕获时锁屏进行验证：错误码应为 `SCREEN_LOCKED`。
