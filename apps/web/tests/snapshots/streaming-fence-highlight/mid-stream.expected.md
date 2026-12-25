- main:
  - navigation "Session hierarchy":
    - button "Rename session": Stream one TypeScript fence for
  - text: Running Standard mode
  - tablist:
    - tab "Chat" [selected]
    - tab "Trajectory"
  - text: Stream one TypeScript fence for the highlighting snapshot. {{clock}}
  - button "Copy"
  - button "Edit and resend"
  - button "Branch into a new conversation"
  - text: ts
  - button "Wrap lines" [pressed]
  - button "Copy"
  - code: "const first: number = 1 const second = \"two\" let tail"
  - status: Agent is running
  - button "Attach files or run commands"
  - textbox "Message the agent…"
  - button "Turn on plan mode": Plan
  - button "Stop"
  - text: Default workspace
  - 'button "Access mode, current: Approve for me (From workspace default)"': Approve for me
  - button "Select model, current streaming-fence-highlight-test/streaming-fence": streaming-fence-highlight-test/streaming-fence

---

{
  "language": "ts",
  "pre": {
    "className": "shiki css-variables",
    "style": "background-color: var(--shiki-background); color: var(--shiki-foreground);",
    "tabIndex": "0"
  },
  "lines": [
    [
      {
        "text": "const",
        "style": "color: var(--shiki-token-keyword);"
      },
      {
        "text": " first",
        "style": "color: var(--shiki-token-constant);"
      },
      {
        "text": ":",
        "style": "color: var(--shiki-token-keyword);"
      },
      {
        "text": " number",
        "style": "color: var(--shiki-token-constant);"
      },
      {
        "text": " =",
        "style": "color: var(--shiki-token-keyword);"
      },
      {
        "text": " 1",
        "style": "color: var(--shiki-token-constant);"
      }
    ],
    [
      {
        "text": "const",
        "style": "color: var(--shiki-token-keyword);"
      },
      {
        "text": " second",
        "style": "color: var(--shiki-token-constant);"
      },
      {
        "text": " =",
        "style": "color: var(--shiki-token-keyword);"
      },
      {
        "text": " \"two\"",
        "style": "color: var(--shiki-token-string-expression);"
      }
    ],
    [
      {
        "text": "let",
        "style": "color: var(--shiki-token-keyword);"
      },
      {
        "text": " tail",
        "style": "color: var(--shiki-foreground);"
      }
    ]
  ]
}
