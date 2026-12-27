# Google Workspace 和 Microsoft 365 连接

[English](office.md) | 中文

在插件页分别连接各项产品。先在自己的 OAuth 应用中登记 Orsus 回调网址。Google 需要客户端 ID 和密钥。Microsoft 使用公共客户端 ID 和委托权限，除表中所列权限外还会请求 `offline_access`。账号持有人在服务商的登录页授权。部分权限可能需要管理员批准。连接的内置规则决定访问范围和审批要求。

Gmail 会核对已授权的邮箱地址。其他应用每次重新登录都会创建独立连接，不会继承已有规则。请为各连接设置易于区分的名称，尤其是使用多个账号连接同一服务时。

| 应用 | 可读取的内容 | 可执行的更改 | OAuth 权限 |
| --- | --- | --- | --- |
| [Gmail](https://developers.google.com/workspace/gmail/api/guides/sending) | 收件箱中的邮件 ID、邮件头和摘要 | 向一个地址发送纯文本邮件 | gmail.readonly, gmail.send |
| [Google 日历](https://developers.google.com/workspace/calendar/api/v3/reference/events/list) | 主日历上即将开始的活动 | 创建不邀请参与者的活动 | calendar.events |
| [Google 文档](https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/batchUpdate) | 第一个标签页的段落 | 在末尾追加文本 | documents |
| [Google 表格](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/update) | A1 表示法指定的范围，默认为 A1:Z50 | 用 RAW 模式按原值写入单元格 | spreadsheets |
| [Google 幻灯片](https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/batchUpdate) | 幻灯片 ID 和形状中的文字 | 区分大小写，替换所有匹配文本 | presentations |
| [Google Tasks](https://developers.google.com/workspace/tasks/reference/rest/v1/tasks/insert) | 任务清单 | 向清单添加任务 | tasks |
| [Outlook](https://learn.microsoft.com/graph/api/user-sendmail) | 收件箱邮件预览 | 向一个地址发送纯文本邮件 | Mail.Read, Mail.Send |
| [OneDrive](https://learn.microsoft.com/graph/api/driveitem-list-children) | 根目录或指定文件夹的内容 | 在根目录创建文件夹，重名时失败 | Files.ReadWrite |
| [OneNote](https://learn.microsoft.com/graph/api/onenote-post-pages) | 页面标题和修改时间 | 在默认分区创建页面 | Notes.ReadWrite |
| [Microsoft To Do](https://learn.microsoft.com/graph/api/todotasklist-post-tasks) | 任务清单 | 向清单添加任务 | Tasks.ReadWrite |
| [SharePoint](https://learn.microsoft.com/graph/api/site-search) | 站点搜索结果和站点中的列表 | 只读 | Sites.Read.All |

Google 权限名称的统一前缀为 `https://www.googleapis.com/auth/`。连接 Google 文档、表格或幻灯片时，填写文件网址中 `/d/` 与下一个斜杠之间的文件 ID。每个连接只操作一个文件。OAuth 授权本身可能覆盖其他文件，请相应限制登录账号的权限。保存连接前，服务会通过读取请求检查访问权限。

分页列表只返回服务商第一页中连接条数上限以内的结果。Outlook 接受请求表示 Microsoft 已将邮件加入发送队列，投递仍可能失败。HTTP 测试使用模拟响应核对请求格式和响应处理，不访问真实账号。
