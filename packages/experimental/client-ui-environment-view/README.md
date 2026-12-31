---
description: "Watch an Agent's isolated browser or desktop in the right sidebar and take over its controls."
kind: "package-reference"
---

# @moonweaveai/orsus-experimental-client-ui-environment-view

English | [中文](README.zh.md)

## Summary

Use the environment view to watch or control the Session’s Agent browser, or switch to an isolated desktop via the monitor icon. The screen control icon beside the account in the left sidebar opens local full-screen control and links back to its Session.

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

The browser opens on a local start page. The address field accepts a URL or a search. A disconnected view offers recovery and cannot claim control. A status row under the preview shows who is acting, offers Take over or Use my screen, and holds the More menu. For the built-in Agent tab, the More menu carries Back, Forward, Reload and the address field; other browsers keep them above the preview. A `#/computer` address opens the most recently updated computer Session that is running or waits for a person, else the most recently updated computer Session, with this tab open on the computer it operates; a window narrower than 1024 px shows only the Session. `#/computer/browser`, `#/computer/screen` and `#/computer/vm` choose only among Sessions of that computer. With no such Session, a new Session opens with the tab on the named surface: the desktop for `screen` and `vm`, else the browser.

The Host projects `computerUse` onto Sessions (`tab` after `browser_*` calls, `mine` or `own` after `cua` calls by environment isolation) so the sidebar groups computer Sessions, and `workDevice` (`host`, `container` or `ssh`) so the composer names the device before the devices are listed. Blank browser pages show an address field and scale the virtual cursor. The cursor appears only after a computer action records a pointer position. A step opened from the transcript draws the positions recorded on its screenshot: the pointer for a coordinate action, a box for a drag and numbered boxes for annotate marks. An action on an accessibility element records window coordinates, not screenshot pixels, and Browser tools record no position, so neither draws a mark. The right sidebar's add-tool menu opens the same tab as Desktop (Primary+Alt+8): a Session in the Host world starts on the card for this computer, without reading the screen, and another Session on its desktop surface. Choosing Browser returns the tab to the browser surface. While the Session has not operated this computer, an approval it waits on leaves the card's status as ready.

Choose Browser in the tab guide, or assign a key to the dock command in the shortcut settings. The pane handles expansion and closing. A strip above the picture lists the computers, each with its own menu to wake, sleep, restart, reset or remove it; the device menu under the message box switches where the Session works and manages SSH hosts; the panel's … menu saves routines and takes and restores snapshots. Testing an SSH connection or browsing its folders uses the fields on screen and saves nothing. Only visible computer tiles of the expanded Dock request thumbnails. Return control or finish signing in before switching surfaces. A running connection test can be stopped. Restart keeps the conversation on its computer; Sleep and removing an SSH host are refused while a conversation uses them.

Click inside the browser preview to type or paste. When using an input method, only the committed text is sent. The share of actions that used no tokens appears after the first recorded operation.

Add agent computer creates an independent local computer. When the Host reports `canBootstrapLocalContainer`, creating or waking a computer starts the runtime on demand. Concurrent requests for the same computer share one setup. Allow several minutes and 10 GB of free disk space on first use. Retry if desktop startup fails. When automatic startup is unavailable, follow the installation link and check again. An explicit socket override disables launch. Startup checks the Engine every `runtimePollMs` (1500 ms) for up to `runtimeStartTimeoutMs` (90 seconds). Provisioning uses an existing local desktop image or pulls the configured image when allowed.

When a VPN hides website addresses, or only the proxy can look a name up, it asks for permission; with it Orsus can no longer check whether a website name leads into the home or company network, and the permission can be withdrawn with More › Check website addresses again. Above the picture a network line appears only when the computer has no internet or needs the permission. This status does not test Internet access. Browser-only proxies and VPN credentials stay on the Host. While Settings › Agents' computers is open, setup progress appears by itself.

A newly created Agent with an `own` charter and no provider appears in the list of Agents awaiting a computer. Choose Create independent computer in Messages or select that Agent in the device picker. The Host must confirm the selected provider for the same Agent before creation. Creating a local computer leaves existing SSH assignments intact. Once the computer starts, the Host refreshes engine availability. The device strip reads the cached status. When a desktop connects or the first browser frame arrives, the client rechecks any offline report from before startup. The warning remains if the engine cannot be reached. If earlier attempts left several matching desktops, the device strip shows the current binding or prefers a running desktop. Selecting a desktop keeps its exact environment ID. Other records and their data remain intact.

Selecting a computer outside the current Session shows a read-only preview. A Session that operates a computer opens with its Dock beside the conversation the first time it is in view in a window at least 1024px wide. The closing answer of a completed computer turn that is one headline, optionally followed by a list, shows as a result card. A turn whose last computer step failed is not shown as done, and its answer stays plain text. The composer device picker changes where the Session runs. Choose Local, open SSH to select a saved host or type a host alias from `~/.ssh/config`, or open Agent computer to give an Agent a computer or manage desktops. Adding or removing an Agent computer first changes that Agent's charter `environment` as the signed-in member, so only an owner or admin can do it; the Host then provisions or destroys what the charter says. When the computer cannot be created, the charter change is undone and the same control tries again. The menu lists each Agent computer by its Agent's name. The trigger names the bound one: the Agent whose computer the Session log records, also when the environment registry no longer lists it. When an SSH connection fails, the menu stays open and states the reason. Each SSH host is listed once by name; choosing it connects when no connection is live, also after a failed or lost connection, and the reason includes the words of the SSH client. Open Connection details and saved hosts to enter an SSH endpoint. The address field accepts `user@host`, `user@host:port` or a pasted `ssh` command; sign in with your SSH settings, a password or a key file. A new server's SHA-256 fingerprint is shown to accept or reject. A password or passphrase is stored only when Remember is ticked. The picker reuses a saved alias or imports only that alias. Save and connect tests the profile before binding it to the Session. Changing the host, port, username or authentication method clears saved credential access for the draft. On a loaded page in the built-in Agent tab, choose More › Sign in to pause the Agent and suspend screencasting. Choose Hand back to resume. A Session that operates this computer, and the choice of this computer in the target menu, show a card with the control-bar entry without reading the screen; a surface picked afterwards stays. **Manage SSH hosts** removes a host after a confirmation (a host of the SSH config file is hidden and can be shown again; the file is not changed), renames it and searches a long list. Opening the SSH list dials the saved hosts in the background; the latency shown is one round trip. A connection record without a host name is listed only while in use, and code hosting services are not offered. While an SSH host connects, the picker, the tab and the SSH dialog show the step (signing in, examining the server, downloading and sending Node.js with its percentage, starting) with a Cancel button. A host that cannot run the helper is marked as files only, with the reason and what to install.

Settings › Computer use shows the transcription provider shared by the screen bar and dictation. Switching modes preserves the recognition language. Cloud mode sends new recordings to the selected provider. If a mode is unavailable, check that a streaming provider supports your language. If saving fails, reopen settings and verify the selection before recording. The microphone indicator reads the recording frame’s permission without starting a recording.

When this computer's screen cannot be used, Settings › Computer use and the dock name the cause and the next step, and **Check again** probes anew. A missing macOS permission also names the running copy of Orsus, or the program it was started from, and how to renew a grant left by an older copy. **Check** in the full-screen settings loads screen control, lists displays, takes one picture kept in memory, reads the pointer and checks input without sending any, and names each result.

Settings › Computer use › Apps agents may control lists every application answered with “Always allow”: its name, where it is and since when. **Remove** takes the decision back at once, also for running work. Only the owner of the Host can remove one.

While a browser sign-in waits for the person, a card above the composer opens the tab, hands control back, or stops the turn, and it appears from the Session log without the tab having been opened, and resuming a Session records the return of a handoff that ended with its process; the tab holds the sign-in view, and its status row reads the site to sign in to. An unanswered approval of the Session shows in the status row as waiting for approval, and a Session with computer operations reads Done there when its latest turn completed and Stopped when that turn was cancelled or interrupted. Clicking the tab title opens the device picker, and dragging it moves the tab.

A sign-in on the supervised browser page (no Desktop tab) is an ordinary takeover that any attached view can claim: the status row shows the site with Sign in, then Finish sign-in & hand back.

"Sites agents can visit" in Settings › Computer use applies to every `browser_navigate` call. The default allows any site. Blocked sites are refused in every mode. "Only listed sites" refuses other sites. "Ask for new sites" waits for approval on the first visit to a site that is not listed; a completed visit is remembered until the Host restarts. Links followed inside a page and redirects do not ask.

Choices in Settings › Computer use are saved in this plugin's profile entry (`computerUse`) and apply at once and at every start. Switching full-screen computer use off stops an open screen session, refuses new ones, and releases the global shortcut. The default size, source, and registry mirror prefill the form for a new Agent computer. The idle time also applies to existing Agent computers; "Never" waits 24 days. The built-in tab can be chosen only where Desktop provides Agent tabs. Agents always keep their own browser profile, and a sleeping computer always keeps its files; both switches say so when clicked.

In Settings › Computer use, save “How you like things done” to the `computer-use-settings` preference in global Memory. Saving an empty field clears only that preference. If Memory is unavailable, retry the read before editing. Other settings remain available. The Computer Dock saves routines from the current Session’s recorded CUA steps. With Memory enabled, review the routine there before replay.

Open in takeover selects the browser in the approval's Session. After approving, select Take over in the connected view to accept control. Later tool calls wait, and the surface switch locks. Return control revokes input immediately and resumes tool calls after the Session saves the return. Return also starts after `maxTakeoverMinutes`, when the binding changes, or when the Session closes. If Return control reports a mouse button release failure, the Agent stays paused. Try Return control again, or end the Session if the controlling view disconnected.

On a network-enabled Docker desktop, select **Take over**, then **Allow public web** and confirm. This permission starts off. All applications on the desktop can now visit public websites beyond the allowlist, subject to [egress restrictions](../environment-egress/README.md). Select **End web access** to revoke it. Returning control, a timeout, a binding change or a disconnected controlling view also revokes it. Other approvals remain independent. This option does not apply to the host, SSH or a browser-only view.

The plugin's settings are viewer and stream limits, screencast quality and size, the VNC port, tools that keep running during a takeover (`exemptTools`), the maximum takeover time, and the choices of Settings › Computer use (`computerUse`). The generated [configuration catalog](../../../docs/config-catalog.md) owns the complete schema. `vncPort` must equal the VNC port of [computer use environments](../computer-use-env/README.md).

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

The Host uses `ctx.agentBrowserTabs` only for same-world Sessions in built-in tab mode. Isolated environments and external browsers use `ctx.browserEnvironment`. The Host delegates host-desktop preview frames exclusively to `ctx.hostScreen` with structured status frames (`HOST_SCREEN_READY`, `HOST_SCREEN_UNAVAILABLE`, `HOST_SCREEN_PERMISSION_REQUIRED`) and no shell `screencapture` fallback, and reaches container/VM desktops through the provider's own port stream to the environment's configured loopback VNC port, and, when that stays silent for `vncFallbackMs` or the provider has none, through a leased subprocess relay beside it. It asks again every `vncRetryMs` until the server greets, and reports a screen that stayed silent for `vncAnswerTimeoutMs`. The path uses no TCP port of the Host, so proxies and VPN tools cannot interrupt it. While it connects, the panel names the running step; a picture that stopped is reconnected by itself, also after sleep or a network change, and a failed one offers one button that restarts the computer. The desktop accepts VNC from the image or the computer-use provider. The client starts a new noVNC handshake for every connection. A binding change ends the old stream and drops its queued frames. Reconnect reads the current binding. An eligible Host view completes its default environment binding before connecting. Selecting a missing target is rejected rather than reported as a successful switch.

The control-plane snapshot projects registered target states and cached telemetry. Opening the device picker and completing a target or container action never wait for live resource-usage samples from other containers.

The Host authorizes human input on the attached stream that starts or claims the takeover. It waits for baseline listeners to settle, up to `summaryTimeoutMs`, before enabling input. Watching a desktop permits shared RFB negotiation and display updates. Framebuffer update requests refresh the environment's GUI idle timer. Keyboard, pointer, clipboard and resize messages require a takeover. Before collecting the return summary, the Host drains accepted input and sends a release for any desktop buttons still held. Later non-exempt Session tool calls wait until the return is saved. If the append fails, Return control retries the same record with input still revoked. An open desktop or browser view holds the display, so it never stops while someone watches. A person whose view lost its connection gets control back when the picture returns; until then the takeover stays open and any attached view can claim it.

Each takeover transition is appended to the Session before publication. When the human inbox is mounted, it also records the start and end in its audit stream with the environment id, takeover id, and any redacted return summary. The Session owns control state. An audit-stream write failure is reported in the Host log. The browser runtime uses `onStart` and `registerSummarizer` to produce the summary that the Session projection supplies to the model.

The Client plugin registers the `environment` tab type, one view model per Session, and the `ctx.environmentViewTab` service that opens the tab in a named Session. The model owns the stream and keeps the surface the human last chose. Multiple views share its connection; mounting another view does not cancel a target switch. Reload and final-view release cancel pending calls and release their busy state, and cancelled responses cannot overwrite a later selection. Opening a named Session waits for its sidebar seat without navigating the main page. A single viewer can fit its built-in browser to the pane. Layout messages never claim input control, resize a shared view, or move a sign-in window. When the picture of an agent computer stops, the model keeps the last one on screen and connects again by itself five times within about a minute. The tab then offers Reconnect, and a restart of the computer if that does not help or its screen failed.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Browser environments](../browser-use-env/README.md) — the browser the screencast shows.
- [Computer use environments](../computer-use-env/README.md) — the desktop and its VNC server.
- [Environments](../../../docs/subsystems/environments.md) — bindings, isolation and leases.
- [Right sidebar](../../client/ui-sidebar-right/README.md) — tab types and the guide.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the logged `computer/takeover` `returned` summary injected into request context (visited origins, cookie names by domain, and workspace file changes, plus target and duration notices for `host` and `tab` takeovers) until the turn producing an assistant message from that request completes, with taint tracking reporting the summary as an untrusted observation before dispatching any request containing it.

#### KV Cache effect

The context block changes once the summary is available and again after the turn that receives it ends. Requests between those changes can reuse the prefix. The summarizer configuration bounds the block's length.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The desktop supports shared RFB connections with None security to an isolated environment's loopback VNC server. Unsupported protocol messages and messages larger than `maxVncChunkBytes` end the stream.
- Tool calls already running when takeover starts can finish during takeover. Other Sessions sharing the environment can still run their tools.
- Viewing holds an environment lease. If the graphical idle timeout stops a VNC server owned by the computer-use provider, start the desktop through that provider before reconnecting.
- The summary text of a browser takeover belongs to the browser runtime; a desktop takeover has no summarizer and returns without text.
- The heartbeat does not yet read `ctx.environmentTakeover.list()` as a busy reason.
- The Desktop view needs `node` inside the environment image for its relay process.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

None.

</details>
