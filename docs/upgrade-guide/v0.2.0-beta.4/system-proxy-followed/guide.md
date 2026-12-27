---
kind: upgrade-guide
description: "Without proxy variables, the Host now follows the operating system's proxy while it runs, including SOCKS and PAC."
---

# Check which proxy the Host uses

English | [中文](guide.zh.md)

## Change

Before, `orsus` read the system's HTTP(S) proxy once at launch. Now, when no `HTTP_PROXY`, `HTTPS_PROXY` or `ALL_PROXY` is set, Host requests follow the macOS, Windows or GNOME setting as it changes, including SOCKS5 and a PAC file that names one proxy. A PAC file that needs its script leaves requests direct. The Desktop update check follows the system proxy too.

## Migration

1. To pin one route, set `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY`; a proxy from the environment is never replaced.
2. To ignore the system proxy, set `ORSUS_DISABLE_SYSTEM_PROXY=1`.
3. Verify with your proxy's access log after a model request.
