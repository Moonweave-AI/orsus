---
description: "Shared React UI atoms for the orsus web client: controls, icons, markdown and math rendering, and the terminal/read/diff/search/web output cards (zero Cordis)."
kind: "package-library"
---

# @moonweaveai/orsus-client-ui-primitives

English | [中文](README.zh.md)

## Summary

Use `orsus-client-ui-primitives` to build web-client controls and render agent output with shared React UI. It includes standard controls, icons, anchored overlays, and renderers for Markdown with TeX, terminal output, file reads, diffs, search, web retrieval, and JSON. The renderers handle untrusted model output by dropping raw HTML, restricting links, and parsing ANSI escape sequences. The components import no Cordis runtime; callers supply localized labels, and theme-facing colors use `--dsw-*` design tokens.

Use `Sheet` for a dismissible side editor, `ConflictNotice` for revision recovery and `HoldToConfirm` for a destructive action. `AgentCapabilityEditor` accepts localized labels and a Host-supplied catalog.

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

In kit menus, a background marks keyboard focus. A checkmark identifies the current option.

An explicit Session id opens history even if the catalog is incomplete. Only creation binds an agent. Callers set `continueExisting` to send a new prompt when reopening a Session.

Inside the application frame, the default dialog and sheet header places its heading at the end of the navigation trail. Returning to a parent invokes the dialog’s close action and respects a pending edit or confirmation.

`Sheet` is a square trailing-edge panel over a light, unblurred scrim. An application can provide two optional contexts. Under `RightPanelContext`, a top-level sheet holds the single right panel: it renders at once when the slot is free; otherwise it first asks the holder to close, and when the holder refuses it never renders and its `onClose` runs. A sheet nested in another dialog does not claim. Inside `SidePeekContext`, a sheet renders as a region covering the peek body, with a back control named by `closeLabel` in place of a second dialog; it keeps the shared focus trap and Escape order and registers with the peek, which asks it to close before replacing the body. A sheet counts as refusing when it is still mounted after its `onClose` returns.

A dialog rendered inside another stacks above it, also when both mount in one commit. A dismissal requested by the right panel, the peek or the navigation trail asks nested dialogs first, deepest and newest first; one refusal leaves the enclosing `onClose` uncalled. An owner that clears `open` itself is not asked. A sheet inside a centred dialog opens above that dialog, not inside the peek. While a sheet covers a peek body, the peek dialog carries the topmost such sheet's `shortcutModal`.

`Toast` uses the theme’s toast background and label colors in both light and dark modes. `Menu` data rows and `MenuItemButton` component rows accept owner-provided effective shortcuts and align their keys at the trailing edge as muted text without a background, including submenus. `ShortcutKeys` defaults to unboxed keys for menu and inline hints. `keyHint` names a fixed combination written in macOS symbols for the visiting device, such as `Ctrl+Enter` for `⌘↵` on Windows and Linux; `Button.kbd`, the approval cards, context menus and hint bars apply it. Its `tooltip` variant uses lighter keycaps over the dark bubble and groups plus-separated combinations into one filled block. `Tooltip.shortcutKeys` vertically centers keycaps beside optional localized action text, or shows only keys when the label is empty. The optional `className` supplies owner interaction styles. `Modal` uses the frame’s shared overlay inset, with a minimum 24px viewport margin. Its mask leaves the Windows caption unpainted while the full-viewport layer blocks background clicks. `Modal` and the settings shell share top-layer Escape and Tab handling through `useModalLayer`, restoring the previous focus on close. `closeTopModal(document)` requests the foreground modal’s current close action; newer menus or unregistered dialogs block dismissal of the modal behind them. Components use `isBehindModal` to avoid moving focus behind a nested dialog. Menus consume their local Escape before modal dismissal. `observeComposition` supplies the same composition-end and legacy IME guard to local modal and recording handlers; callers dispose its document listeners with their interaction lifetime.

Automatic modal entry and modal/menu return focus, including after Escape and application close shortcuts, use `focusWithoutRing(element, options?)` to suppress the outline until Tab or directional navigation resumes normal focus styling. Dialog containers keep their outline-free styling. Existing borders, shadows, and error states remain intact. Mark a dialog's initial control with `data-modal-autofocus` so the modal captures its invoking control before moving focus. Controls mounted with the dialog must not use React `autoFocus`, which runs before that capture. Tab and Shift+Tab from the dialog container enter its first and last focusable controls.

This package is a Web-shell build input. Its static ESM retains third-party imports and styles for Vite; independent consumers supply its development dependencies ([dependency rules](../AGENTS.md#dependency-declaration)).

Compose feature UI from these atoms whenever the web client needs a standard control or an agent-output renderer. They render through React only and take `--dsw-*` design tokens from the theme, so they fit any plugin without importing the theme or the slot system.

<a id="component-catalog"></a>
### Component catalog

Check this table before writing a control in a feature package. A plugin cannot import another plugin's component, so this package is the only place a control can be shared: reuse what fits, and lift a deliberate visual difference into a prop rather than starting a second copy. The `lab` namespace (`import { lab } from '@moonweaveai/orsus-client-ui-primitives'`) holds the design-lab controls: Button, IconButton, Badge, Count, Chip, Tabs, Segmented, Field, Skeleton, EmptyState, ErrorState, PageHeader and Spin, plus the shared kit: Avatar, Bot, Input, Select, Switch, MenuItem, Dropdown, Menu, SelectMenu, Picker, TextField, NumberField, Tree, DecisionCard, AgentApproval, ResizablePane, SplitView, PageFrame, the right panel and the inline editors. Kit copy comes from the typed `lab.en` and `lab.zh` dictionaries; supply the active one through `lab.LabCopyContext`, and toasts and the agent theme through `lab.LabToastContext` and `lab.LabThemeContext`.

`lab.AgentApproval` shows Allow similar from now on as its own button for a repeatable action or one with `similar`, keeps the choices that end in the menu beside Allow once, and prints `similar` under the buttons.

| Export | What it is |
|---|---|
| `Button` | Clickable pill; `variant` selects `primary` (filled, one per view), `secondary`, `ghost`, `danger` (red text), `danger-solid` (the confirming button of a destructive dialog), `outline`, or `toolbar`; no variant draws an edge line; `size` selects `xs`, `sm`, `md`, or `lg`. A keyboard hint is part of its accessible name. Its ref targets the native button for focus and overlay anchoring. |
| `Dialog`, `ConfirmDialog` | The one modal form dialog built on `Modal`: a fixed header, a scrolling body and a fixed footer, with a hairline on each edge only while content hides behind it. `size` is `sm` 440, `md` 560 or `lg` 680 (`wide` and a pixel `width` also work). Escape, the scrim and the close button close a clean dialog; with `dirty` they open the localized `discard` prompt instead, which takes the dialog's place until it is answered. Cmd/Ctrl+Enter calls `onSubmit`, focus starts on `data-autofocus`, else the first body field. `steps` shows a stepper, `tabs` underline tabs, `head` replaces the title block, `onFiles` accepts dropped files and `static` renders the card inline. `soft`, also on the dialogs below and `RiskConfirmation`, draws the look of the settings, customization and organization pages: a lighter backdrop, no shadow, softer status tones and icon lines of constant width. `ConfirmDialog` is the only home of the solid danger button and starts on Cancel. |
| `CreateDialog` | Linear-style create form: context chip, borderless title and description, a row of `PropertyPill` controls, and a footer with an optional "Create more" switch, Cancel and a primary action with a Cmd+Enter hint. |
| `SettingsDialog`, `SettingRow` | Settings and configure dialog: an inline-editable name, `SettingRow`s (label and help left, control right, stacking below 520px), optional tabs and footer, and a final unboxed `danger` section whose actions use the `danger-text` button. Settings save in place. |
| `PropertyPill` | 28px property control; an empty value shows the placeholder, `variant="add"` draws an unset property as a dashed pill with a plus sign, and the ref anchors a menu. |
| `QuietField`, `QuietArea` | Borderless filled text fields: the field tint at rest, an accent ring on focus. `QuietArea` grows to `maxRows`; `bare` removes the fill. |
| `Switch` | Two-state toggle, 32×18. The thumb is white in both themes, on a neutral track when off and the accent when on. Disabled controls use half opacity. `label` is required, so the control cannot ship unnamed. |
| `ReadOnlyNotice` | The notice above a Session that cannot take input here, archived or opened by a viewer, with its actions at the end. |
| `ViewOnlyBar` | The bar above content the reader may only read, with one request for edit access. A waiting request shows as pending and cannot be sent again. `ViewOnlyRequestButton` is that request alone, for a notice with its own look. |
| `SegmentedControl` | Tablist of two or more equal-width segments with one sliding indicator, for switching a card or panel between a few modes; the owner holds the selection and `label` names the list. `id` seeds each tab's id (`<id>-<value>`) and the panel it controls (`<id>-<value>-panel`), which the owner renders and points back at the tab with `aria-labelledby`; a segment may be `disabled` with a `title`, and `disabled` on the control locks every segment while the shown panel has work in flight. |
| `Checkbox` | Labeled native checkbox with controlled state, keyboard interaction, and disabled styling; the caller supplies localized `label` text. |
| `Input` | Single-line text entry for search boxes and inline forms. Its ref targets the native input for focus and is cleared on unmount. Placeholders use the theme’s tertiary text color. |
| `InlineEditor` | Autofocused multi-line inline editor for short drafts such as queued messages and goals. It grows with its text and its width up to six lines, then scrolls; Enter saves, Shift+Enter breaks the line, Enter during IME composition does nothing, and Escape cancels. The caller supplies the localized `label` and rebinds the scrollbar on an elevated surface. |
| `Menu`, `MenuItemButton` | Dropdown of `items` data rows, separators, and group labels, with nested submenus; `children` adds component rows, each a `MenuItemButton` (`separatorBefore` starts a new group), in the same list. Every row shares the styling, the keyboard walk, and the focus return; closing stays the owner's state change for both kinds. While open, ↑/↓ (with Home and End) walk the list, Tab settles the focused row, and Escape or Shift+Tab close back to the anchor; selecting a row also returns the keyboard to the anchor unless the owner moved it itself. Only a keyboard on the anchor or inside the list is intercepted, and `autoFocus` decides solely whether opening focuses the first row. |
| `MenuGroup`, `observeStickyMenuGroups` | Localized, accessible groups for custom menus and listboxes, with shared sticky-heading styling and native intersection/size observation; the caller owns the observer's lifetime. |
| `Pill` | Selectable capsule button for view switchers and filters; takes `active` and `onClick`. |
| `PageHeader` | Page title (`h1`), subtitle, breadcrumb, end-aligned actions, and a tabs slot with one fixed title baseline. `PageFrame` renders it as its header. |
| `Tabs` | Controlled tab strip on react-aria-components, with pill tabs for pages and views and `variant="line"` for tabs inside a popover: arrow keys, Home, End, disabled tabs, optional leading icon and trailing count, and panels for tabs that supply one. |
| `FilterChips` | Toggle chips with `single` or `multiple` selection and optional icon and count; pressing the selected chip in single mode clears it. |
| `Select` | Single-choice dropdown with a popover listbox, typeahead, and a placeholder, on react-aria-components. The caller supplies every label. |
| `SearchField` | Search input with a leading glyph, Enter-to-submit, Escape to clear, and a clear button shown only while there is text. |
| `GlyphPicker` | Popover panel for choosing an icon, emoji or image: line tabs, tint swatches, search, 12-column grids with arrow, Home and End keys, recently used emoji and skin tones. Wheel and touch scrolling of its lists runs on the main thread, so a fast scroll over colour emoji never shows empty rows; a slow machine shows fewer frames. The owner supplies the icon set, emoji groups and labels and encodes the saved value. |
| `useRowWindow` | Draws only the rows of a list of more than 50 (or a given number) that are near the window, in normal flow with spacers for the rest; keeps the reader's place while rows are measured, added above or grow late, and keeps focused, selected and pinned rows drawn |
| `Figure`, `ChangeChip` | `Figure` writes one or more numbers with a quiet unit in three sizes. `ChangeChip` shows the change against an earlier period as an arrow, an amount and a sentiment; `label` says it as a sentence. |
| `Spark` | Small picture of recorded values, as columns for amounts per day or as a line for a level, with the first and last date. The pointer and the arrow keys read exact values. Nothing is drawn for fewer than two values. |
| `StatCard`, `StatRow`, `TrayCard` | `StatCard` holds one figure with its label, optional change and one picture, and can open a page. `StatRow` places such cards side by side. `TrayCard` puts a title, a hint and actions above an inset body. In a card narrower than 560px a picture placed beside the figure moves below it. |
| `WeekCard`, `weekFigure` | `weekFigure` groups recorded events by local day and compares the last seven days with the seven before; it returns nothing without a recent record. `WeekCard` shows such a quantity as a `StatCard` with its change and a `Spark`; `countWriting` and `durationWriting` write the amounts. |
| `SplitBar`, `StrokeMeter`, `RankBars`, `HourGrid` | Pictures of what a whole is made of: one bar in parts, upright strokes, ranked rows with bars, and squares per hour or day. Names and amounts always stand as text beside the drawing. |
| `IconTile`, `categoryHueOf`, `hueStyle` | Coloured rounded square behind a category icon, in one of the fixed category hues; `variant` selects a soft tint or a solid fill. |
| `ProgressTrack` | Thin progress bar in the data colour with an accessible value; an optional mark shows where the plan expects the progress to be. |
| `TrendChart`, `trendValueAt` | Straight line of recorded progress over time with an optional scale, plan, earlier period, forecast, events and dates. The pointer and the arrow keys read exact values. `trendValueAt` reads the value of the drawn line between two points. |
| `localDayOf` | The calendar day of a moment for the person at this browser, as the day number stored dates use. |
| `Card` | Bordered surface with optional heading and header actions, three padding steps, and no shadow. |
| `ListRow` | 32px or 36px row with leading, title, meta, and trailing slots; `actions` replace the trailing value on hover or focus-within, stay visible on touch pointers, and stand outside the row button. |
| `TreeRow`, `useTreeKeys` | 32px tree row with depth indent, chevron, icon, label and meta, shared by every tree and folder list. `useTreeKeys()` returns the container `onKeyDown`: arrow keys, Home, End, Left and Right to fold, expand or climb, and typeahead by name. Rows expose `data-tree-*` attributes; `onOpen` activates the row and `onToggle` the chevron. |
| `TaskStatusIcon` | The status circle of a task, drawn at the caller's size; used by projects and by the task linked to a database row. |
| `EmptyState`, `Skeleton`, `SkeletonRows`, `Avatar` | `EmptyState` is one left-aligned column in the middle of its area: line art (`illustration`) or an `icon` for a card, a `title`, a `body` saying what the place is for, an optional `hint` with another way and its keys, one `action`, and one quieter `secondary`; a page form fills the height below the header, `compact` fits a panel, dialog, or section; `ErrorState` is its failed counterpart with a retry; `filtered` adds a row that states what filters hide and shows it; `Skeleton` keeps its final size and paints after `SKELETON_DELAY_MS` (300ms) unless `delayMs` says otherwise; agent `Avatar`s are rounded squares with a `state` ring (`idle`, `thinking`, `working`, `waiting`, `blocked`, `done`) and an `artwork` slot for a supplied SVG. |
| `kit.AnimeAvatar`, `kit.AgentAvatarPicker` | The picker lists 40 layered character portraits in AV01–AV40 order. Only geometric avatars offer tints. Arrow keys follow the displayed rows. Live previews track the pointer and express 12 activities. A resting portrait is one image; it becomes a drawing while it moves. Reduced motion keeps the pose still. Saved original artwork stays bound to its digest until a new selection. |
| `kit.AgentAvatar` | A classic agent portrait stands on a tile tinted with its face color, the same on every page. The 40 character portraits have no tile. With `holdsAtRest`, the face holds its pose while the agent is idle or waiting for approval, and the presence dot keeps its pulse. |
| `SegmentedTabs` | Controlled equal-width tabs with a sliding indicator and Left/Right, Home, and End navigation. `appearance="line"` uses a plain underline on an unfilled row. The caller supplies labels, tab/panel ids, and panel content. |
| `Tag` | Read-only pill; `outline` and `neutral` use the flat control fill, `solid` the selected fill, `quiet` no fill; `success`, `info`, and `warning` add a colored dot to neutral text, and `danger` tints the pill. |
| `PathLabel` | Single-line file path with subdued directories, a primary filename, and the full path on hover. Fitting paths align left; clipped paths preserve their suffix with a left-edge fade that updates on path and size changes. |
| `StateDot` | Solid green `done`, amber `warning`, red `error`, and neutral-grey `idle` marks in a 10px slot, plus a tertiary-grey 14px rotating `ongoing` loader whose animations pin to document time zero on mount and on every animation restart, such as a list reorder, so every visible loader rotates in phase. `aria-hidden`, so the render site owns the name. `appearance="step"` shows a filled check for completion and a hollow pending circle. |
| `ConnectionIndicator` | Inline connection-recovery control across outage, retry, and recovered states. |
| `DisclosureRow` | 24px compact disclosure that lays title and content side by side. The header supplies tertiary at rest and secondary on hover; text and icons inherit it regardless of expandability or open state unless the caller supplies a feature-specific override. Semantic status colors remain explicit. Collapsed rows preview a down chevron on hover, and expanded rows keep an up chevron visible. `headerAccessory` places an independent action outside the disclosure target and shimmer; with an accessory, the title row shrinks to its content width. Memoized with shallow prop comparison; keep callbacks and React-node props stable when their content is unchanged. |
| `TextShimmer` | One left-to-right highlight across a row’s title, separators, summary, and suffix, with a 300ms initial delay, a one-second sweep and a 500ms rest. The mask spans the content width, capped by the visible row and tilts 15° from vertical, with a flat peak and soft edges. The moving decoration stays clipped to the row without enlarging its scrollable area. Base text inherits the caller’s color, including hover changes; the theme supplies the translucent highlight. Place icons and chevrons outside `TextShimmer` so only text and separators receive the highlight. A string child uses the same retained text interface; nested `TextShimmer` instances share the outer animation. Composite children render twice while active and must have no effects or element ids. Mark separators with `data-shimmer-decoration` so their fill receives the highlight. `DisclosureRow` forwards `contentClassName` for the text area and `contentLayoutClassName` for its inner layout. The inert decorative copy is excluded from interaction, selection, and accessibility; text updates retain the animation, and reduced-motion mode keeps the static base. |
| `Modal` | Centered dialog over a page mask. A nested dialog can intercept keys with `onKeyDownCapture` before document Escape handlers. The scrim and dialog fade in, honoring reduced motion. The scrim does not blur the page. `container` limits the scrim to one positioned element, so the rest of the window stays usable; `--dsw-modal-scrim` on the overlay replaces the scrim color. |
| `RiskConfirmation` | Sensitive action gated behind an explicit checkbox. |
| `Tooltip` | Hover and keyboard-focus text anchored to a cloned child; optional `delayMs` controls hover delay and `focusDelayMs` controls keyboard-focus delay, both defaulting to 0 ms. Optional `portal` rendering escapes clipping containers and ancestor stacking contexts that cap the bubble's z-index. |
| `HoverCard`, `HoverCardGroup` | Readable, optionally copyable hover preview; a physical list can opt cards into shared first-display dwell and exclusive display. |
| `ImageLightbox` | Shared image modal with focus restoration and Escape dismissal. |
| `Toast` | A transient notice closes on dismissal or after its hold and fade. Closing leaves the optional action untouched. |
| `SettingsForm`, `SettingsValueField`, `SettingsSecretField` | The frame and the controls of a plugin's settings page: the frame takes its copy as `labels`, saves only on its button, discards on unmount, and shows an empty view while its namespace is not served; a value field shows staged text with the overridden badge and reset; a secret field starts blank, requests no saved-password autofill, and reports only whether a value is configured. |
| `SettingsFormModel`, `settingsNumberField`, `settingsTextField` | The staged-edit model behind such a page over a settings scope: drafts are staged and written on save, a field is overridden by its presence in the user layer, and a save that did not land keeps its drafts. |
| `JsonTree`, `JsonBlock` | Read-only JSON inspection. |
| `MarkdownText`, `MarkdownDelegateProvider`, `CodeBlock` | Untrusted GFM with TeX math, owner-delegated HTTP(S) navigation, and highlighted code. `CodeBlock` accepts opt-in `lineNumbers`; copied source excludes the gutter, and `contentRef` exposes its stable source wrapper to an owner that uses it as a scrollport. Set `showHeader={false}` when the owner supplies its own language and copy toolbar. |
| `renderTexToReact` | Render TeX directly for editable inline or display equations; uses the same KaTeX parsing, error rendering, and theme styles as Markdown. |
| `relativeTimeFormat` | Create the formatter behind phrases such as "2 days ago" for a language and unit length; Chinese phrases get a space between the number and the word after it. |
| `formatReadTime`, `folderNameOfTrimmed` | Show when a folder listing was read, as a time today or a day and time, and the last name of a POSIX or Windows folder path. |
| `UserTextRun`, `ReferenceChip` | Uninterpreted inline text and business-resolved reference labels or activation buttons. |
| `CommandText` | Selectable command or argument text; only horizontal overflow adds a named keyboard focus target. |
| `TerminalBlock`, `ReadBlock`, `DiffBlock`, `SearchBlock`, `WebBlock` | The agent-output card matching each tool-result intent. |
| `FileDiff`, `DiffUnifiedLine`, `DiffSplitLine`, `useDiffHighlights` | A file comparison with line numbers, unified or side by side, and the lines a page needs to draw only the visible part. |
| `icons/*`, `FishLogo`, `BrandWordmark`, `ProviderMark`, `CliMark`, `ReferenceIconRegular`/`ReferenceIconMedium`, `LinkIconRegular`/`LinkIconMedium` | Glyphs and brand marks. The thinking glyph keeps an inset orbit within its 16px view box. Use `LinkIconMedium` for 14px clickable-link categories and known-site marks; `brandColors` opts into installed site colors while neutral marks retain theme ink. `ProviderMark` is the Google, GitHub, or Apple mark on an account sign-in button. `CliMark` is the logo of a command-line agent such as Claude Code or Codex, and a terminal for a command the person added. |
| `CharacterScene` | Decorative picture for greetings and guides: characters of the avatar roster by id, icon or logo tiles, and a speech bubble, in the colors of the current theme. `hands` puts their hands on the edge below them, and `eyes` shuts or half opens their eyes, for example while a password is typed. |
| `CharacterStage` | Full page with a sky, one card in the middle and characters looking over its edge. The card changes its height smoothly between steps. |
| `PictureChoice`, `PicturePreview`, `drawPicture` | Choice of a profile picture: that of the sign-in account, a character, a letter, or an own image that is moved and zoomed. `drawPicture` returns the choice as a small embedded image, or null for the picture of the account. |
| `PermissionIconReadOnlyRegular`/`Medium`, `PermissionIconWorkspaceWriteRegular`/`Medium`, `PermissionIconFullAccessRegular`/`Medium`, `PermissionIconAutoReviewRegular`/`Medium` | Permission-mode glyphs for read-only, workspace-write, full-access, and auto-review choices. |
| `PluginArtworkTerminal`/`Loop`/`Subagent`/`Search`/`Default` | Fixed-palette 36×36 plugin artwork; `Terminal` supplies the light-blue prompt in plugin cards and sidebar guide entries. `Default` marks plugins without artwork of their own. Def ids are per-instance, so the same artwork repeats safely on one page. |
| `GuideArtworkBrowser`/`Files` | Fixed-palette 36×36 browser and folder artwork for sidebar guide entries. |
| `FileTypeIcon`, `classifyFileType`, `fileExtension` | A category-colored 28px file or folder glyph and the shared case-insensitive filename mapping behind it. Code and configuration files use detailed full-color technology glyphs; use `LinkIconMedium` for link-leading glyphs and image previews for image content. |
| `languageForPath`, `CODE_HIGHLIGHT_EXTENSIONS`, `useCodeHighlighter` | The lazy line-token highlighter shared by code preview and diff review. The filename grammar selection is re-exported from `@moonweaveai/orsus-util-code-language`, the single extension table also behind the read card's persisted short-id `lang` hint. |

Four pairs are easy to confuse:

- **`Tag` against `Pill`.** Reach for `Tag` for a read-only badge at the 11px capsule size, and for `Pill` when the capsule is selectable (`active` and `onClick`, as view switchers and filters use) or when it must sit on a 24px text line — `TerminalBlock` renders its exit status as a static `Pill` for exactly that reason. Size decides as much as interactivity here; the two are not interchangeable.
- **`Pill` against `SegmentedControl`.** A row of `Pill`s is a set of independent chips — each one toggles on its own, and several may be active. `SegmentedControl` is one choice among a few mutually exclusive modes, drawn as a tablist with one indicator, and it comes with the tab keyboard pattern (arrow keys walk the segments, only the selected one is in the tab sequence); the Models settings add card switches its two forms with it.
- **`DisclosureRow` against a card.** The row lays its title and content side by side at a fixed 24px. A card that stacks a name over a description is a different layout, and belongs in the feature package — `ui-settings-plugins`' `PluginCard` is the precedent and records why.
- **`FoldToggle` against the exported surface.** It is package-internal and not exported; the output cards use it for their head-tail fold.

Writing your own component in your own package is fine when the need is genuinely specific. What is not fine is copying a control that already exists here — and once a second package needs the same control, it belongs in this package.

### Controls and icons

Use `AppMark` in the directory, detail view and connection dialog. The `mark` field on the app or catalogue entry selects a bundled Simple Icons asset. The control falls back to a configured generic icon or the first letter of the name.

Pass a localized `label` to `BrandWordmark`. The wordmark is decorative; `includeMark={false}` displays just the name when a separate slot supplies the mark.

The catalog above lists what each export is for; this section covers the behavior that props alone do not show. Product icon names omit artboard sizes and end in `Regular` for a 1.5px stroke or `Medium` for a 2px stroke; the `size` prop controls rendered dimensions. Named components keep the chosen weight visible at import sites; the library owns stroke geometry instead of consumer CSS overrides. Each product, reference, link, and permission glyph intentionally keeps both weight exports even when the current product uses only one, so callers can choose emphasis without adding another API later; fill-only pairs render identically. `IconWarningOutlineRegular`/`Medium` use a circle; `IconWarningTriangleOutlineRegular`/`Medium` use a rounded triangle. `FishLogo` and `BrandWordmark` fill brand slots. `FileTypeIcon` renders the traditional 28px spreadsheet, folder, HTML, image, Markdown, generic, PDF, PPT, video, and Word glyphs, and uses the imported square technology artwork for the established 48 code and configuration categories. The import replaces artwork only: archive-only categories do not extend `CodeFileType`. `classifyFileType` applies exact filename, prefix, suffix, optional project-context, and extension rules in that order; React names win over TypeScript/JavaScript, Angular suffixes win over their base extension, and a Dart file becomes Flutter only when the supplied project files contain a `pubspec.yaml` with `flutter:`. Markdown and SVG remain traditional Markdown and image files. Spreadsheet mappings include CSV, TSV, Excel workbooks and templates, OpenDocument spreadsheets, and Numbers; KEY maps to slides, while RTF/ODT/Pages map to documents. `fileExtension` exposes the same basename and final-dot parsing for adjacent metadata labels. Traditional glyphs use a solid category-colored sheet with a white mark and translucent white corner; the generic code glyph uses angle brackets and a slash at the supplied 1.35px stroke; the generic file uses a grey sheet and darker grey corner. Callers may override the sheet color through `--dsw-file-type-icon-color`. The full-color technology artwork is the deliberate exception and retains its embedded palette. All glyphs are decorative and carry no label. `LinkIconMedium` is the leading glyph for clickable artifact links — globe, folder, code, image, document, or plain paper, and for a `url` link the mark of a well-known site named by its `href` — the developer sites a transcript usually cites (GitHub, GitLab, npm, PyPI, Stack Overflow, MDN, Wikipedia, Hacker News, YouTube, X, Bilibili, Zhihu, Juejin, CSDN) and mainstream search, video, social, shopping, and reference sites (Google, Baidu, DuckDuckGo, TikTok, Netflix, Spotify, Facebook, Instagram, Reddit, Telegram, WhatsApp, WeChat, QQ, Weibo, Taobao, AliExpress, eBay, Quora, V2EX, Apple) — while `classifyLinkPath` folds the shared file types into that existing six-category vocabulary. `ConnectionIndicator` renders a warning-colored disconnected action whose permanent retry glyph marks the retry action beside the owner-supplied outage label, the shared ongoing loader in the same warning color as its label whose one-to-three dots advance every 500ms independently of retry timing, or a success-colored recovered status. Clicking either warning state requests an immediate reconnect; no hover interaction changes the copy. The pill fades in on appearance, fades out for 150ms before unmounting, and sizes to its current label. Its owner supplies visibility, the recovery hold, localized labels, and the immediate-reconnect callback; the primitive uses no native title tooltip. `useAnchoredPosition` and `useAnchoredMaxHeight` keep floating panels and bottom-anchored overlays clamped to the viewport and following their anchor; anchored overlays and portalled `Menu` add 20px to the frame's published top clearance, or keep 20px in native fullscreen, while preserving their own minimum margins in ordinary browsers. `HoverCard` keeps its portaled preview reachable across the anchor gap and can expose a copy button through the `copyText` prop. Its `preview` variant uses the anchor or `widthAnchorRef` element’s width minus 48px, centers the panel with 24px side insets, and places it above or below the row within the viewport. The panel keeps the frame’s top clearance, caps its height at 420px, and follows content and anchor resizing; Escape or pointer and keyboard activation of the anchor dismisses it. The whole preview fades in and out over 100ms; a closing preview stops receiving pointer input and unmounts after the fade. Re-entering the anchor during the fade restores it. Reduced-motion preferences suppress the transition. Copy labels are required only when copying is enabled. `HoverCard` and nested action tooltips display independently; use `Tooltip.portal` to layer the small bubble above the card. A visible nested `Tooltip` suppresses only its enclosing tooltip, not the hover card. `Toast` uses the owner's `holdMs` for both the fade delay and its hold-and-fade lifetime. Rerenders with unchanged `holdMs` do not restart that lifetime; completion uses the latest callback, and fully faded actions cannot receive input. A new component key restarts the banner. `rankByName` is the `/` menu's shared candidate ranker for the command and skill sources: the query must be a case-insensitive ordered subsequence of the name; prefix hits rank first, then alignment score, then source order. Portalled `Menu` lists follow their anchor during dragging and CSS transforms, and stop tracking when closed. `Menu.autoFocus` focuses its first enabled item, supports Arrow Up/Down and Home/End navigation, and focuses the first button in the anchor on Escape; it is opt-in for action menus.

`Tooltip` reads the anchor on hover or keyboard focus and fits its bubble from `ResizeObserver` border-box sizes. The bubble stays hidden until its first fit, slides inside the horizontal viewport margin, and flips above or below only when the opposite side fits. Label-size and viewport changes reuse the anchor coordinates; fitting does not synchronously measure the bubble or trigger a React render. Opt-in `openOnClick` also lets an informational button pin the same bubble for reading and associates it with the anchor description. Another click, Escape, Tab, or an outside pointerdown closes it; ordinary action tooltips still dismiss on click.

<a id="rendering-agent-output"></a>

`HoverCardGroup` owns private state for one mounted physical list. A `HoverCard` with `grouped` shares the first actually displayed card's dwell: subsequent cards replace the current card immediately during the same pointer interaction. The list and its active portaled card form one pointer interaction: the pointer may enter the card to read or copy, then return to another list item for immediate replacement. After the pointer leaves both, the shared dwell resets when the active card closes through its existing pointer-grace and close lifecycle; the group adds no separate timer. Leaving a list with no active card resets the dwell immediately. Opening an inline card by keyboard focus while the pointer is outside the list does not warm the next pointer visit. Exclusive display includes fading previews: ordinary preview dismissal retains its fade, but a group replacement removes the previous card immediately. Cards without `grouped` remain independent.

Product icons render Lucide glyphs behind the stable `Icon<Glyph>Regular` and `Icon<Glyph>Medium` names. One stroke family scales with the glyph: `Regular` is 1.5 and `Medium` is 2 units wide on the 24-unit grid, so a 16px `Regular` icon draws a 1px line; use `size={16}` in controls and `size={20}` in toolbars. The default size of each glyph is the one it had before the swap, so existing call sites do not move. Imports are named, so the bundle carries only the glyphs used. Solid-state glyphs (`Pin`, `Like`, `Dislike`, `Stop`, `TriangleRight`) fill with `currentColor`; `CloseCircleFill` and `CheckCircleFill` map to the outline circle glyphs because a filled disc would hide the mark inside it. `IconTreeCorner` keeps its hand-drawn elbow because Lucide has no corner connector without an arrow; the permission, reference, link, and file-type icons keep their own artwork and the 1px and 1.3px strokes. The mapping:

| Icon | Lucide glyph | Default size (px) |
|---|---|---|
| `IconNewChatOutline` | `SquarePen` | 16 |
| `IconSearchOutline` | `Search` | 16 |
| `IconGlobeOutline` | `Globe` | 14 |
| `IconMonitorOutline` | `Monitor` | 16 |
| `IconLaptopOutline` | `Laptop` | 16 |
| `IconCloudOutline` | `Cloud` | 16 |
| `IconSettingsOutline` | `Settings` | 16 |
| `IconPanelLeftOutline` | `PanelLeft` | 16 |
| `IconPanelRightOpenOutline` | `PanelRightOpen` | 16 |
| `IconEllipsisOutline` | `Ellipsis` | 16 |
| `IconPlusOutline` | `Plus` | 16 |
| `IconCheckOutline` | `Check` | 16 |
| `IconBranchOutline` | `GitBranch` | 16 |
| `IconChevronDownOutline` | `ChevronDown` | 14 |
| `IconChevronLeftOutline` | `ChevronLeft` | 14 |
| `IconChevronRightOutline` | `ChevronRight` | 14 |
| `IconTriangleRightFill` | `Play` (filled) | 14 |
| `IconChevronUpOutline` | `ChevronUp` | 14 |
| `IconCloseOutline` | `X` | 16 |
| `IconCloseFill` | `X` | 14 |
| `IconCloseCircleFill` | `CircleX` | 16 |
| `IconCopyOutline` | `Copy` | 16 |
| `IconRefreshOutline` | `RefreshCw` | 16 |
| `IconLikeOutline` | `ThumbsUp` | 16 |
| `IconLikeFill` | `ThumbsUp` (filled) | 16 |
| `IconDislikeOutline` | `ThumbsDown` | 16 |
| `IconDislikeFill` | `ThumbsDown` (filled) | 16 |
| `IconShareOutline` | `Share2` | 16 |
| `IconDeliverDoc` | `FileOutput` | 16 |
| `IconEditOutline` | `Pencil` | 16 |
| `IconThinkOutline` | `Atom` | 16 |
| `IconAgentPresetOutline` | `Bot` | 16 |
| `IconBrowseOutline` | `AppWindow` | 16 |
| `IconContextInjectionOutline` | `FileInput` | 16 |
| `IconLinkOutline` | `Link` | 16 |
| `IconRightOutline` | `ArrowRight` | 16 |
| `IconRightUpOutline` | `ArrowUpRight` | 16 |
| `IconEnhanceOutline` | `WandSparkles` | 16 |
| `IconTrashOutline` | `Trash2` | 16 |
| `IconWarningOutline` | `CircleAlert` | 16 |
| `IconCheckCircleFill` | `CircleCheck` | 16 |
| `IconWarningTriangleOutline` | `TriangleAlert` | 16 |
| `IconUserOutline` | `User` | 16 |
| `IconUsersOutline` | `Users` | 16 |
| `IconPaperPlaneOutline` | `Send` | 14 |
| `IconStopFill` | `Square` (filled) | 16 |
| `IconPaperclipOutline` | `Paperclip` | 16 |
| `IconLoadingOutline` | `LoaderCircle` | 16 |
| `IconDownloadOutline` | `Download` | 16 |
| `IconPlayOutline` | `Play` | 16 |
| `IconWifiOffOutline` | `WifiOff` | 16 |
| `IconFileSearchOutline` | `FileSearch` | 14 |
| `IconTerminalOutline` | `SquareTerminal` | 14 |
| `IconPauseOutline` | `Pause` | 16 |
| `IconFullscreenOutline` | `Maximize` | 16 |
| `IconCodeOutline` | `Code` | 16 |
| `IconCordisPluginOutline` | `Puzzle` | 14 |
| `IconApiOutline` | `Webhook` | 14 |
| `IconPersonalizationOutline` | `SlidersHorizontal` | 16 |
| `IconMentionOutline` | `AtSign` | 14 |
| `IconDocumentOutline` | `FileText` | 14 |
| `IconPullRequestOutline` | `GitPullRequest` | 14 |
| `IconAgentQuestionOutline` | `MessageCircleQuestion` | 14 |
| `IconDecisionOutline` | `Scale` | 14 |
| `IconBanOutline` | `Ban` | 14 |
| `IconProjectAddOutline` | `FolderPlus` | 16 |
| `IconFolderOpenOutline` | `FolderOpen` | 16 |
| `IconFolderOpen` | `FolderOpen` | 16 |
| `IconFolderClose` | `Folder` | 16 |
| `IconLightOutline` | `Sun` | 16 |
| `IconDarkOutline` | `Moon` | 16 |
| `IconFollowsystemOutline` | `Monitor` | 16 |
| `IconDataOutline` | `ChartColumn` | 16 |
| `IconDatabaseOutline` | `Database` | 16 |
| `IconClockOutline` | `Clock` | 16 |
| `IconHistoryOutline` | `History` | 16 |
| `IconGaugeOutline` | `Gauge` | 16 |
| `IconSendOutline` | `SendHorizontal` | 14 |
| `IconQueueOutline` | `ListOrdered` | 14 |
| `IconChecklistOutline` | `ListChecks` | 14 |
| `IconHomeOutline` | `House` | 16 |
| `IconInboxOutline` | `Inbox` | 16 |
| `IconMessagesOutline` | `MessagesSquare` | 16 |
| `IconFolderKanbanOutline` | `FolderKanban` | 16 |
| `IconCalendarOutline` | `CalendarDays` | 16 |
| `IconNetworkOutline` | `Network` | 16 |
| `IconListFilterOutline` | `ListFilter` | 16 |
| `IconBookOpenOutline` | `BookOpen` | 16 |
| `IconArrowLeftOutline` | `ArrowLeft` | 16 |
| `IconListPenOutline` | `NotebookPen` | 16 |
| `IconGoalOutline` | `Target` | 16 |
| `IconMemoryOutline` | `Brain` | 16 |
| `IconModelOutline` | `Cpu` | 16 |
| `IconClusterOutline` | `Waypoints` | 16 |
| `IconAutomationOutline` | `Zap` | 16 |
| `IconMinusOutline` | `Minus` | 16 |
| `IconArrowUpOutline` | `ArrowUp` | 16 |
| `IconWrenchOutline` | `Wrench` | 16 |
| `IconBugOutline` | `Bug` | 16 |
| `IconTestTubeOutline` | `TestTube` | 16 |
| `IconEyeOutline` | `Eye` | 16 |
| `IconEyeOffOutline` | `EyeOff` | 16 |
| `IconCrossCircleOutline` | `CircleX` | 16 |
| `IconShieldCrossOutline` | `ShieldX` | 16 |
| `IconAppearanceOutline` | `Palette` | 16 |
| `IconLanguageOutline` | `Languages` | 16 |
| `IconNotificationOutline` | `Bell` | 16 |
| `IconKeyboardOutline` | `Keyboard` | 16 |
| `IconSparkle` | `Sparkles` | 16 |
| `IconInspectOutline` | `ScanSearch` | 12 |
| `IconSkillOutline` | `BookOpenText` | 16 |
| `IconQuestionOutline` | `CircleHelp` | 14 |
| `IconInfoOutline` | `Info` | 14 |
| `IconPluginPinwheelOutline` | `Fan` | 16 |
| `IconAlarmClockOutline` | `AlarmClock` | 16 |
| `IconArchiveOutline` | `Archive` | 20 |
| `IconWrapLinesOutline` | `WrapText` | 16 |
| `IconNowrapFill` | `AlignLeft` | 16 |
| `IconWrapFill` | `WrapText` | 16 |
| `IconCompareSplitOutline` | `Columns2` | 16 |
| `IconPlanOutline` | `ClipboardList` | 14 |
| `IconCompactOutline` | `FoldVertical` | 16 |
| `IconShieldOutline` | `Shield` | 16 |
| `IconLockOutline` | `Lock` | 16 |
| `IconFolderGitOutline` | `FolderGit2` | 16 |
| `IconGitCompareOutline` | `GitCompare` | 16 |
| `IconCheckCircleOutline` | `CircleCheck` | 16 |
| `IconUnarchiveOutline` | `ArchiveRestore` | 20 |
| `IconPinOutline` | `Pin` | 16 |
| `IconPinFill` | `Pin` (filled) | 16 |
| `IconFlatListOutline` | `List` | 16 |
| `IconWorkspaceTreeOutline` | `ListTree` | 16 |
| `IconChevronsUpDownOutline` | `ChevronsUpDown` | 16 |
| `IconArchiveOffOutline` | `ArchiveX` | 16 |
| `IconArchiveCheckOutline` | `PackageCheck` | 16 |
| `IconSlidersTwoOutline` | `Settings2` | 16 |
| `IconMicrophoneOutline` | `Mic` | 16 |
| `IconTreeCorner` | hand-drawn elbow (no Lucide match) | 10 |

`isComposingKey` tells a key handler that Enter or Escape belongs to an input method. `useUnmountSave` stores a blur-saving field that closes without a blur. `toSpreadsheetText` and `fromSpreadsheetText` keep CSV text cells from running as formulas and restore them. The block menu of the Lab editor starts with Insert below.

### Rendering agent output

Fragment-only Markdown links are offered to the optional `openInternalLink` delegate. Returning true claims navigation; otherwise the browser keeps ordinary fragment behavior. The delegate owns target validation and authorization.

The nearest `MarkdownDelegateProvider` supplies optional `openExternalLink` and `openFile` navigation callbacks. Nested providers replace the enclosing capabilities, and callback changes reach already-rendered links without rebuilding Markdown. Its `openFile` makes local Markdown links clickable after settlement. Absolute and workspace-relative paths support percent escapes and `#L24` / `#L24-L30` fragments; ranges open at their first line. Literal `?` and `#` in filenames must be percent-encoded. The tooltip uses the decoded path and supplies the accessible name when the label is empty. The callback receives the decoded path and optional line, while the renderer preserves the label and displays a file icon. Without a callback, local links remain text. URL schemes, queries, unsupported fragments, and malformed destinations never reach the file opener.

`MarkdownText` renders untrusted GFM and TeX math, blocks unsafe links and images, and can turn resolved file mentions into explicit controls. A surrounding `MarkdownDelegateProvider` receives sanitized HTTP(S) URLs from ordinary clicks; modified clicks and links outside a provider retain native external-anchor behavior. When the owner passes a `pathImages` vocabulary, image destinations that are local media paths rewrite to displayable URLs on settled renders only (the same streaming gate as file mentions); without a vocabulary, local destinations remain inert alt text. Rewritten images accept HTTP(S), data, blob, and the Desktop `orsus-app://app/api/file` route; authored Desktop URLs remain inert. A load or decode failure replaces the image with its authored alt text, or the original destination when alt is empty; `fileImages` additionally supplies a localized failure prefix. Changing the image source permits a fresh load. While a reply streams, it freezes completed blocks, advances a top-level open fence by completed lines, and highlights that fence from saved Shiki grammar state. Completed token lines enter fixed-size React groups, so later chunks reconcile only the growing group; an unchanged fence retains that DOM when the final full parse resolves cross-document syntax. `TerminalBlock`, `ReadBlock`, `DiffBlock`, `SearchBlock`, and `WebBlock` render the matching tool-result intent with copy controls, overflow handling, and ANSI processing where applicable. `JsonTree` and `JsonBlock` inspect JSON values read-only, while `UserTextRun` renders uninterpreted text and `ReferenceChip` renders business-resolved labels. An explicit `onActivate` makes a chip a keyboard-accessible button; repeated pointer clicks and an existing text selection do not activate it, while keyboard activation remains available. Labels inherit their host’s wrapping policy. Recognition and JSON transforms belong to [ui-conversation](../ui-conversation/README.md#sent-user-text).

`MarkdownText` defaults to `variant="body"`. Use `variant="compact"` for secondary content: its 13px text and 20px line height follow the content-size setting, all heading levels use the same size with weight 600, and paragraphs and lists use tighter spacing. Text, links, and code keep the tertiary color; dotted underlines distinguish links. Code headers scroll with their blocks. Tables and math stay enabled at the surrounding text size and scroll horizontally within the available width. Both variants share the parser and streaming cache.

`CodeBlock.toolbarLabels` enables the shared code-card header and spacing. `ReadBlock` and `DiffBlock` use the same header: tertiary-colored language and filename text, secondary-colored copy and wrap icons, and hover or keyboard-focus tooltips. Missing or unsupported languages use the owner’s localized code-block title; mixed-language diffs use that title too. Code cards share typography and content insets; their headers and bodies use the same background in both themes. Read gutters fit the largest returned line number, and diff fills cover the full scrollable row. The wrap toggle keeps a fixed accessible name and exposes its state through `aria-pressed`; its tooltip describes the next action. Wrapping is local to each mounted card and never changes copied text; code fences start wrapped, while reads and diffs preserve source columns until wrapping is enabled. Compact Markdown shares this toolbar, spacing, and code typography while retaining monochrome text. With `toolbarLabels`, source previews can pass `wrap` to follow their owner’s preference and show only the language and copy icon; owner CSS retains the source layout.

`DiffBlock` compares the old and new content by line. It shows actual additions and deletions with up to three neutral context lines on each side, separates distant changes with `⋯`, and excludes shared context from tool-summary totals. The card ends after the diff body. Search stops beyond 256 line additions/deletions per fragment; those fragments display and count the complete old and new contents as a coarse replacement, including shared lines. Copy includes the full displayed diff with its prefixes. A final newline is treated as a terminator; differences only in the presence of a final newline are not displayed.

`JsonTree` clamps collapsed strings to `collapsedStringLines` (three by default). Expanded strings show raw text, retain sibling commas, and fit within the window and outer scrolling containers. Resize and ancestor-scroll events update that limit. Row copy feedback updates independently of JSON value rendering; pending clipboard writes cannot update a different row or an unmounted tree.

`ImageLightbox` is the shared original-image modal with focus restoration and Escape dismissal. Like `Modal`, its mask leaves the Windows caption unpainted, and its close control sits 20px below the caption. The internal thumbnail renderer receives loading/failure labels from its owner. `HoverCard.inline` keeps a file link in the text flow and uses the shared menu material, keyboard-visible focus, and placement above or below the anchor without covering it. Escape closes an open thumbnail even when focus is elsewhere; subsequent Escape presses reach the owner. `MarkdownDelegateProvider.fileImages` supplies a decoded-path resolver and complete image labels: settled image links gain hover previews, and standalone images gain lightbox activation. Image-only anchors retain their single navigation target. The parser recovers only complete, unescaped, standalone local image references with bare spaces and an unambiguous supported image suffix; code and ambiguous destinations remain literal.

### Localizing copy

The atoms cannot read the application locale, so every piece of user-facing copy arrives through required label props. `HoverCard`, `TerminalBlock`, `JsonTree`, `CodeBlock`, `MarkdownText`, `JsonBlock`, `ConnectionIndicator`, `Modal`, `DiffBlock`, `ReadBlock`, `SearchBlock`, and `WebBlock` accept complete localized labels. The package owns no language fallback; omission fails typechecking, and each feature maps its typed `t` seat into the primitive's label interface.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

`PageFrame` is the single page layout spec. Every page is left-aligned at the same x with the same horizontal padding (`--dsx-page-pad`), and the `PageHeader` title row owns the only top offset, so titles share one baseline on every page. The `content` and `wide` presets cap the right edge only; a reading page still starts at the same x and is never centered. Pages adopt it instead of setting their own padding, margins or centering. `PageFrame` places the localized heading, actions and tabs above a responsive column; the actions wrap below the title when the row is too narrow. The content and wide presets cap the body at 720 and 1120 px respectively. At default density, `Button` uses heights of 28, 32 and 40 px for small, medium and large controls. Its accent variant follows the personal accent preset. Menus and cards follow the [shared radius rules](../../../docs/web-styling.md#corner-radii-and-settings-cards); feature classes preserve control geometry.

`Menu.listClassName` styles the menu card independently of the anchor wrapper, including in portal mode. Leading icons use the `--dsw-alias-menu-icon` color; destructive icons retain their error color.

`Menu` delegates its card material to `MenuSurface`; custom menus use the same component. `MenuSurface` forwards div props and refs, uses translucent fill and blur, and accepts `compact` for the smaller radius. Its default relative positioning contains the material layer; caller classes can supply fixed or absolute placement. On macOS, its non-interactive backing follows the card through CSS anchors and unmounts with it; the backing requires the Web shell’s isolated body. Feature classes control layout and elevation, while the component owns material and outer radius ([menu rules](../../../docs/web-styling.md#component-rules)). Modal masks retain their dark translucent fill without background blur.

`MenuGroup` renders a `role="group"` section named by its localized heading, with an instance-owned heading id. It shares heading typography, spacing, and sticky positioning between custom menus and listboxes. Headings are transparent at rest; only `data-stuck` enables the theme's 94%-opaque group-header fill in either palette. Outside `data-platform="darwin"`, headings use `--dsw-radius-md` corners; the enclosing menu keeps its translucent material.

Call `observeStickyMenuGroups(viewport)` from an ordinary effect after rendering `MenuGroup` sections as direct children of an unpadded, borderless scroll container. Native intersection and viewport-size observations update the background asynchronously, without synchronous layout reads or scroll listeners. Headings remain transparent until observations identify a group crossing the viewport top; CSS owns their sticky positioning.

Group membership is captured at setup. Dispose before observing changed groups, including after filtering, and clean up on unmount. Cleanup disconnects the observers, ignores queued callbacks, and clears managed `data-stuck` attributes. A viewport without direct groups acquires no observers. Without `IntersectionObserver` or `ResizeObserver`, headings keep CSS sticky positioning but remain transparent.

<details>
<summary>Implementation internals — click to expand</summary>

The package enforces one separation: presentational React atoms with zero Cordis and zero slot knowledge, styled only through `--dsw-*` tokens, while every feature-specific concern (locale, session data, composition) stays in the composing plugin.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Public atom exports |
| [`src/markdown/`](src/markdown/) | Markdown and math pipeline: micromark parsing, KaTeX typesetting, incremental streaming renderer, `CodeBlock`/`JsonBlock` |
| [`src/TerminalBlock.tsx`](src/TerminalBlock.tsx) | ANSI escape parsing (`anser`) and terminal card rendering |
| [`src/ReadBlock.tsx`](src/ReadBlock.tsx) / [`src/DiffBlock.tsx`](src/DiffBlock.tsx) | Read and diff cards |
| [`src/SearchBlock.tsx`](src/SearchBlock.tsx) / [`src/WebBlock.tsx`](src/WebBlock.tsx) | Search and web-retrieval cards |
| [`src/icons/`](src/icons/) | Size-neutral `Regular` and `Medium` product glyph components |
| [`src/code-highlighting.ts`](src/code-highlighting.ts) | Shared filename grammar selection and lazy line highlighting |
| [`src/input-modality.ts`](src/input-modality.ts) | Document-wide input modality published on `<html>` |
| [`src/plugin-artwork.tsx`](src/plugin-artwork.tsx) | Fixed-palette plugin artwork with per-instance SVG def ids |
| [`src/useAnchoredPosition.ts`](src/useAnchoredPosition.ts) / [`src/useAnchoredMaxHeight.ts`](src/useAnchoredMaxHeight.ts) | Floating-panel and overlay geometry hooks |
| [`src/row-window.ts`](src/row-window.ts) | Windowing of long lists in normal page flow |
| [`src/settings-form/`](src/settings-form/) | The settings page kit: the staged form model over a settings scope, the value and secret fields, and the form frame |

<a id="input-modality"></a>
### Input modality

[`input-modality.ts`](src/input-modality.ts) tracks input for tooltips and publishes `data-input-modality` on `<html>` for the [theme's focus styles](../ui-theme/README.md#understand-the-implementation). `pointerModality()` is true after pointer input and false after any key, including IME composition keys; `Tooltip` uses it to decide whether focus may show a bubble. The attribute is absent until the first input. A press publishes `pointer`; a non-composing navigation key (Tab, arrows, Home/End, PageUp/PageDown) publishes `keyboard`. Typing, shortcuts, and focus moved by a dialog, menu, or key handler leave the value unchanged, so a control focused that way shows no ring. The listeners live for the document lifetime; Node imports install none.

### Streaming markdown

While a reply streams, `MarkdownText` parses incrementally: all but the trailing two blocks freeze as cached React elements and only the source tail re-parses per chunk, so per-chunk work tracks the tail instead of the whole reply. A final unclosed top-level fence keeps its parsed code node and sends only the last completed line plus the current partial line through the same GFM grammar; a closing fence or ambiguous parse returns to the ordinary tail path. Highlighting likewise resumes from saved Shiki grammar state and publishes only newly completed lines plus the mutable tail. `CodeBlock` seals completed lines into fixed-size React groups, reuses earlier groups, and retains the whole highlighted tree across settlement when code and language are unchanged. The settled full parse still resolves references that crossed the freeze boundary.

### Geometry and overflow

The output cards share one geometry model: `white-space: pre` with horizontal scrolling so column-aligned content keeps its alignment, and a head-plus-tail slice behind an expand button past `maxLines` (default 16) so a long body never stretches the card. `TerminalBlock` uses `CommandText` to keep each authored command line selectable and horizontally scrollable; the prompt and status stay fixed. The run-state dot aligns with the first visual command line, including when the command wraps. Only horizontally overflowing text enters the Tab order as a named group, using the owner’s localized `commandLine(line)` label. Text that fits, including wrapped Jobs commands, adds no Tab stop. Size, text, and font changes update focusability without changing the scroll position. `TerminalBlock` parses ANSI into React spans with a per-line column buffer for cursor movement, honoring erase-in-line, tab stops, and character width. Hosts opt out of the shared geometry per surface: rebinding `--dsl-terminal-command-whitespace` / `--dsl-terminal-line-whitespace` to `pre-wrap` wraps commands and output in full with no sideways scroll, `maxLines: Infinity` disables the fold for hosts capping height through `--dsl-terminal-output-max-height` instead, `copyText` overrides the copy payload (and keeps the control rendered before any output), and `runStateDot: false` omits the run-state dot when the surrounding row already carries the state, reclaiming its gutter via `--dsl-terminal-gutter`. `background` defaults to false and carries the call's background flag. For a background call, `running` indicates launch-call progress: Start shows that indicator; the acknowledgement sets `running` to false and leaves the command static without a state dot or assistive label. Background calls omit output, empty-output placeholders, exit pills, and the default output Copy control; an explicit `copyText` override remains available. The banner divider follows the rendered body, so a running card that streams live output separates its command from the text like a settled card.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages place the atoms in the client stack and the design system.

- [ui-renderer](../ui-renderer/README.md) — the React renderer that mounts the assembled application and binds slot data.
- [ui-tool](../ui-tool/README.md) — the tool-call presentation layer that composes these output cards.
- [ui-conversation](../ui-conversation/README.md) — the chat surface that renders markdown replies and tool cards.
- [ui-theme](../ui-theme/README.md) — the `--dsw-*` token system these atoms style through.
- [Web styling](../../../docs/web-styling.md) — the authoritative styling rules for web client components.

-----

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side UI plugin layer that registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define how the atoms behave at the edges; they are current package constraints, not a component roadmap.

- **Diff search is bounded, input processing is linear** — the edit-distance limit trades precise alignment for a coarse replacement on heavily changed fragments. Normalization, fallback rows, and copied output still scale with input size; the height cap limits visible rows, not those allocations.
- **Known-site marks are a fixed list** — only the named hosts resolve to their own mark, and every other external host keeps the globe; recognizing an arbitrary site would require fetching its icon over the network.
- **Streaming defers cross-boundary reference resolution** — a reference-style link or footnote whose definition sits on the other side of the incremental freeze boundary renders as literal text while the reply streams; the settled full parse at finalize resolves it.
- **A long highlighted fence retains its complete token DOM** — streaming avoids re-parsing, re-tokenizing, and reconciling the completed prefix, but it does not discard old colors or virtualize token spans. Final DOM cardinality therefore still follows the fence's token count; nested/container fences and a pathological single long line remain on the general tail path.
- **Overlong lines stay uncolored** — a source line of 1,000 or more UTF-16 units renders as one plain run in every highlighted surface, because TextMate scanning cost grows superlinearly with line length and a single generated line can otherwise block the page for seconds. The grammar state skips that line, so a comment or template literal that opens or closes on it mis-colors the following lines. Highlighting still runs synchronously during render, so a file with thousands of ordinary lines costs proportionally more.
- **The fish logo is a redrawn approximation** — its font glyph has no exportable vector geometry in the local design data, so a hand-authored recreation stands in until an exact export path exists.
- **`Pill` and `Input` have no design source** — both atoms are self-defined; the sidebar search field and view-tab strip that resemble them are consumer-owned compositions, not these atoms.
- **No `Active` `StateDot` variant** — the supported states are done, warning, ongoing, error, and idle.
- **User-facing copy is required at the render site** — the atoms are zero-Cordis and cannot reach `ctx.locale`; each feature must supply complete localized labels through the primitive's typed props ([decision](../../../.agents/notes/implemented/architecture/2026-08-23-locale-owned-client-ui-copy.md)).
- **`TerminalBlock` is not a terminal emulator** — it renders settled or still-running command output, not an interactive session: SGR colors, carriage return, backspace, erase-in-line, tab stops, and character width are honored; absolute cursor positioning, screen clearing, and alternate-screen sequences are stripped.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
