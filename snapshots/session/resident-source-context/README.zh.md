# Resident 来源上下文

[English](README.md) | 中文

随产品交付的 Headless 配置启动 Host。夹具挂载实际的 Resident 与 SQLite 服务，使用隔离且确定性的记忆模型端口，并在普通 Resident 预设中注册标准记忆工具。首个工作轮次提供原生来源证据。第二个轮次观察实际送给读取模型的请求，并检查对应的已提交记忆区段。召回工具结果可追溯到已持久化的读取回执和原文区间。时点与作用域检查使用同一个存储。

常规回放从写入器生成的两份 Session 文件中获取 Headless 与 Resident 的模型输出流。

```sh
pnpm exec vitest run --config vitest.snapshot.config.ts snapshots/session/headless.snapshot.ts -t 'resident-source-context'
```

要在尚无 Session 代或预期输出文件的目录中记录写入器的首批输出，请使用无密钥的预编排模型输出流并执行刷新。引导程序会忽略其他场景。已有预期输出时，引导程序拒绝运行。

```sh
ORSUS_HEADLESS_SOURCE_BOOTSTRAP=1 ORSUS_SNAPSHOT=refresh pnpm exec vitest run --config vitest.snapshot.config.ts snapshots/session/headless.snapshot.ts -t 'resident-source-context'
```

隔离夹具固定时钟，以稳定证据时间戳。回放对签发的标识与检索耗时进行规范化之前，原始输出必须通过回执和来源比对。检查涵盖呈现的文本与摘要、来源文本字符与偏移、来源角色、日期、作用域和工具结果。
