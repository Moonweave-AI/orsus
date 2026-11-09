---
description: "面向在协议边界接收调用方所报时区的维护者，说明供时间驱动代码使用的时钟端口与 IANA 时区校验。"
kind: "package-library"
---

# dsh-util-time

[English](README.md) | 中文

## 概述

零依赖的时间词汇，分为两部分。`Clock` 端口让时间驱动的代码通过一个注入选项读取当前时刻并调度定时器，测试因此传入确定性时钟而不是修改全局对象；`systemClock` 是平台实现。时区词汇则供接收调用方时区的协议边界使用。`canonicalClientTimeZone` 只接受 `UTC` 或 IANA `Area/Location` 名称，并回答该名称在当前平台上的规范拼写，因此别名不会进入持久记录：时区标识会存储在消息中，并由另一个进程稍后重新推导；别名在该进程中无法与规范名称比较为相等。时区部分只做校验与规范化，不持有失败词汇，因为每个边界抛自己的域码。本库不格式化任何时间。

## 目录

- [使用本包](#use-this-package)
- [API](#api)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

它是**库，不是服务也不是插件**：无 `ctx`、不注册任何东西、不持有状态。

### 接收时钟

读取时间或调度定时器的消费方把 `clock: Clock` 作为选项（默认 `systemClock`），不再调用 `Date.now()` 或全局定时器。测试传入 `dsh-agent-loop-testkit` 的 `createFakeClock`，它实现同一接口和同一规则。

```ts
import { systemClock, type Clock } from '@moonweaveai/dsh-util-time'

function scheduleIdleClose(close: () => void, { clock = systemClock }: { clock?: Clock } = {}) {
  return clock.setTimeout(close, 120 * 60_000)
}
```

所有时钟都把小于 1 毫秒或非数字的延迟当作 1 毫秒，并截断小数。超过 `MAX_CLOCK_DELAY_MS`（2147483647 毫秒，Node 会把更大的值折叠为 1 毫秒）的延迟（包括 `Infinity`）会抛出代码为 `invalid-duration` 的 `ClockError`，且不调度任何定时器。句柄是不透明且互不相同的；`clearTimeout` 与 `clearInterval` 忽略未知或已触发的句柄。时钟从不捕获回调的失败，回调自行处理错误：`systemClock` 下的抛出或拒绝就是进程的未捕获错误。

### 校验时区

在接收时区的那个边界上调用它，让值在进入任何持久物之前先过一遍。不可用的名称回答 `undefined`，由调用方抛出自己的拒绝——Session 提示词用 `session/invalid-time-zone`，subagent 续话用 `subagent/invalid-time-zone`。

-----

<a id="api"></a>
## API

```ts
import { canonicalClientTimeZone, systemClock } from '@moonweaveai/dsh-util-time'
```

| 导出 | 职责 |
|---|---|
| `Clock` | 接口：`now()`、`setTimeout`、`clearTimeout`、`setInterval`、`clearInterval`。 |
| `systemClock` | 基于 `Date` 与全局定时器的 `Clock`，每次调用时读取全局对象。 |
| `TimerHandle`、`ClockCallback` | `Clock` 的不透明句柄类型与回调类型。 |
| `MAX_CLOCK_DELAY_MS` | 定时器延迟上限，2147483647 毫秒。 |
| `ClockError`、`ClockErrorCode` | 类型化失败，延迟超过上限时代码为 `invalid-duration`。 |
| `normalizeTimerDelay(delayMs)` | 所有 `Clock` 共用的延迟规则，供实现方使用。 |
| `canonicalClientTimeZone(value)` | 对接受的时区回答规范的 `UTC` 或 IANA `Area/Location` 名称；空串、带空白、缩写、单段或平台不支持的名称回答 `undefined`。 |

<a id="model-experience"></a>
## 模型体验

时钟自身没有模型可见影响。时区词汇间接影响模型，取决于把规范时区记到持久消息上的那个消费方——`dsh-time-context` 据此渲染该轮模型可见的时区指令与时间戳。

#### KV Cache 影响

自身没有。把时区派生文本注入请求的那个消费方，对该请求的缓存行为负责。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **别名解析取决于运行时的 ICU 数据**——一个别名组规范化成哪个名称由平台回答，因此两个跑在不同 Node 构建上的进程可能给出不同答案。
- **时区部分只做校验**——不格式化、不做偏移运算、不推导 DST、不做时刻换算；需要这些的消费方直接用 `Intl`。
- **`systemClock` 不调用 unref**——待处理的定时器会像全局定时器一样让进程保持存活；不应阻止进程退出的消费方在释放时关闭自己的定时器。
- **没有 `performance.now()` 来源**——时钟通过 `now()` 读取墙上时间；单调的时长测量不在端口范围内。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
