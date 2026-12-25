# Blank Session workspace sidebar

- No selected Session: the panel is closed
- Selected workspace before first message: the toggle opens the panel
- Files: before-chat.md opens in the Files editor
- Narrow viewport: the reopened file fills the viewport
- Terminal: writes a file in the selected workspace before any user message or turn

```json
[
  {
    "active": true,
    "tabs": [
      {
        "title": "Files",
        "selected": true
      }
    ]
  }
]
```
