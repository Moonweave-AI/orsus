---
kind: upgrade-guide
description: "自动化运行现在在代理轮次结束时结束，定时规则忙碌时会跳过到点。"
---

# 按新规则读取自动化运行结果

[English](guide.md) | 中文

## 变更

过去，`ask-resident` 步骤在请求送达后即视为完成。现在运行在代理轮次结束前保持 `running`，失败时带原因代码，例如 `interrupted`、`declined` 或 `model-error`。指定了页面的步骤只有在页面发生变化时才成功；否则以 `page-not-written` 失败，除非代理调用了新工具 `automation_nothing_new`，此时记录 `nothing-new: <原因>`。

未设置 `overlap` 的定时规则现在默认 `skip`（过去为 `queue`）：运行未结束或等待成员时到点，记为 `skipped`。

## 迁移

1. 更新读取 `runs()` 或 `onRun` 的程序：将 `running` 视为未完成，并读取回执详情。
2. 需要继续排队时，在定时规则上设置 `overlap: queue`。
3. 用短间隔的测试定时任务验证：代理完成后运行才给出最终结果。
