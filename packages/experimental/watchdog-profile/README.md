---
description: "Profile layer that runs the watchdog monitor as an independent orsus process on the sdk-minimal profile."
kind: "package-bundle"
---

# @moonweaveai/orsus-experimental-watchdog-profile

English | [中文](README.zh.md)

## Summary

`orsus-experimental-watchdog-profile` runs the [watchdog](../watchdog/README.md) monitor as its own `orsus` process. The layer inserts one row, `watchdog`, on the `sdk-minimal` profile, which supplies the process shell and none of the Host's services. The process holds no Session, credential, or storage access and acts on the Host through the SDK and the restricted watchdog Gateway endpoints.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### Launch the monitor

Only `orsus` launches the monitor; the package has no bin. Export the dedicated watchdog credential the Host uses, add the package to a `sdk-minimal` profile, and start it with stdin held open:

```sh
export ORSUS_WATCHDOG_TOKEN="$(cat /path/to/token)"
orsus plugin --profile sdk-minimal add @moonweaveai/orsus-experimental-watchdog-profile
sleep infinity | orsus --profile sdk-minimal
```

The `sdk-minimal` runtime serves its JSON-RPC peer on stdio and stops cleanly, exit code 0, when stdin closes. Run the command under a supervisor that restarts it on exit; `restartOnHeartbeatTimeout: true` makes the monitor end itself with `SIGTERM` after a Host outage for that purpose. The monitor writes one line to standard error for each tripped rule and each failed Host request.

### Configuration

The row's defaults are the [monitor settings](../watchdog/README.md#use-this-package): `hostHeartbeatTimeoutSeconds` 60, `stuckTurnMinutes` 30, `loopRepeatThreshold` 4, `breakerWindowMinutes` 15, `externalSendRateLimit` 5, `checkIntervalSeconds` 5, and `hostUrl` `http://127.0.0.1:3080`. Override any value through a user patch that targets the row id `watchdog`. The token is read only from the environment variable named by `tokenEnv`.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals</summary>

The package's runtime content is [`cordis.patch.yml`](cordis.patch.yml). Its row loads `@moonweaveai/orsus-experimental-watchdog/monitor`, which declares no injected service, so the plugin mounts in the minimal tree. [`verify-application-entrypoints`](../../../scripts/verify-application-entrypoints.ts) keeps the [application launch](../../../docs/architecture.md) rule: this package adds no bin, executable source, or root script. The process-level test starts `orsus --profile sdk-minimal` with this patch against a keyless Host with real Connection and Gateway. It checks cancellation of a looping turn, the outage line on standard error, and the exit code after stdin closes.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Watchdog](../watchdog/README.md) defines the rules, credential setup, and Host service.
- [SDK minimal](../../bundle/sdk-minimal/README.md) is the base profile.

<a id="model-experience"></a>
## Model Experience

None, as the monitor process runs no model and contributes no model context.

#### KV Cache effect

The package adds no request tokens, so it neither extends nor invalidates a reusable prefix.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These are current package constraints, not a task backlog:

- **Stdin must stay open.** The `sdk-minimal` runtime ends when stdin reaches end of file; the supervisor owns that pipe.
- **No automatic Host restart.** An outage is reported and, when configured, restarts the monitor only.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
