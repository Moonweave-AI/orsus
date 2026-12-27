---
kind: upgrade-guide
description: "Computer use on Windows and Linux reports specific error codes instead of PERMISSION_DENIED."
---

# Handle the new computer-use error codes

English | [中文](guide.zh.md)

## Change

Before, a locked screen, an elevated window, a moved focus and similar states on Windows failed with `PERMISSION_DENIED`. Windows now never raises it; it remains for a missing macOS permission. The new host-screen codes are `SCREEN_LOCKED`, `LOCK_STATE_UNKNOWN`, `CAPTURE_UNSUPPORTED`, `TARGET_ELEVATED`, `TARGET_UNVERIFIED`, `WINDOW_CHANGED`, `NO_WINDOW_AT_TARGET`, `FOCUS_MOVED`, `INPUT_PARTIAL`, `SHARING_DECLINED`, `HELPER_UNAVAILABLE` and `HELPER_TIMEOUT`. `checkPermissions()` can add `problem` with `code`, `message` and `stopsCapture`. The desktop view status adds `HOST_SCREEN_LOCKED`, `HOST_SCREEN_LOCK_UNKNOWN`, `HOST_SCREEN_NO_DISPLAY`, `HOST_SCREEN_UNSUPPORTED`, `HOST_SCREEN_SHARING_DECLINED`, `HOST_SCREEN_HELPER_UNAVAILABLE` and `HOST_SCREEN_HELPER_TIMEOUT`.

## Migration

1. Programs that test for `PERMISSION_DENIED` or `HELPER_CRASHED` from host-screen: handle the codes above, and treat an unknown code as a failure.
2. Read `HostScreenPermissions.problem` before asking a person to grant a permission.
3. Verify by locking the screen during a capture: the code is `SCREEN_LOCKED`.
