---
kind: upgrade-guide
description: "已保存的强调色、文字字体列表和终端字体现在与成员外观同时生效，并可在“外观”中编辑。"
---

# “外观”可编辑 Host 保存的强调色和字体

[English](guide.md) | 中文

## 变更

- `ui-theme` 设置中的 `accent`、`textFontFamily`、`codeFontSize`、`terminalFontSize` 和 `terminalFontFamily` 可在“外观”页面编辑，对整个 Host 生效。
- 成员外观生效时，`accent` 和 `textFontFamily` 现在也会生效。已保存的文字字体列表优先于成员的界面字体。
- `accent: indigo` 表示“跟随主题”，不再有对应色块。青色预设为 `#166d73`。
- `@moonweaveai/orsus-client-ui-theme` 的 `setAccent`、`setFontSize` 和 `setFontFamily` 返回 `Promise<boolean>`；成员外观生效时，只要 Host 可写，`appearance.writable` 即为 true。

## 迁移

1. 打开“设置”中的“外观”。
2. 如强调色或文字字体与预期不符，点击强调色旁的“恢复默认”，或清空文字字体列表。
3. 调用这三个方法的代码可以忽略返回的 Promise。
4. 确认方法：选择一种强调色，重新加载后仍然保留。
