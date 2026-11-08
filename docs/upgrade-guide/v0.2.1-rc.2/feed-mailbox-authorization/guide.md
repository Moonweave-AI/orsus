---
kind: upgrade-guide
description: "Feed mailbox flows that used a general browser inbox now require a mailbox connection and an explicit sender."
---
# Authorize a mailbox for selected Feed senders

English | [中文](guide.zh.md)

## Change

Feed replaces browser inbox and unread lists in the affected mail F2 and F5 flows with messages from the exact sender you select. Each mailbox uses a separate Feed connection. Outlook.com uses Microsoft consent. Gmail, iCloud Mail, Fastmail, Yahoo Mail, QQ, 126, 163, Mail.ru, Yandex, Sina, Tencent Enterprise Mail, and Alibaba Enterprise Mail use an app password or client authorization code. Some accounts require IMAP to be enabled. Gmail requires a personal account that permits app passwords. Fastmail requires a plan that includes IMAP. Proton Mail continues to use its Desktop browser sign-in and now needs an exact sender in F2 and F5.

Your saved browser sign-ins, browser snapshots, and mailbox credentials remain in their existing stores. A browser sign-in does not authorize the mailbox connection. Feed hides snapshots from replaced inbox and unread routes because they do not match the selected sender. Existing GMX credentials and sender subscriptions continue to work. Feed can still use supported browser routes that read the same source data.

## Migration

1. In Feed, select the affected mailbox source and choose **Connect**. Complete Microsoft consent for Outlook.com. For an IMAP source, generate an app password or client authorization code in your mailbox settings and enter it in Feed with your mailbox address. Proton Mail uses **Sign in with browser** if its session needs renewal.
2. Select F2 or F5 and enter the exact sender address. Read the flow and confirm the returned messages match that sender. To collect it automatically, save a subscription with the sender entered. You can remove the old inbox or unread subscription from Feed if you no longer use it.
3. F6 shows saved mail using the provider's flags or stars. The IMAP reader checks flagged messages in the inbox. Microsoft Graph reads flagged mail in the connected Outlook.com mailbox.
