# Plugin Configuration Forms

English | [中文](settings.zh.md)

The [settings service](../../packages/settings/settings/README.md) projects volatile Config fields from active profile entries. The [configuration editor](../../packages/boot/config-editor/README.md) persists edits through Cordis patches. Business consumers read `.get()` on their own Config references.

## Identity and values

A form namespace is the local id of a uniquely addressed entry in the active profile. Multiple plugin instances have separate forms when their entry ids differ. Ordinary fields are excluded. Descriptors carry resolved values, inherited values, explicit profile overrides, and an optimistic revision.

## Edits

`update` merges submitted fields. `replace` resets live fields to inherited configuration before applying submitted fields. `mutate` addresses individual paths, preserving secrets absent from a client response. Every write validates the complete Config and refuses stale revisions before persistence.

`settings/document-updated` invalidates form descriptors after Loader configuration changes. It is a UI notification; consumers use `loader/volatile-update` only when they need to refresh registration facts.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxinterfacelanguage--interfacelanguage"></a>

### `ctx.interfaceLanguage` — `InterfaceLanguage`

Language of sentences a Host writes for the person, read when each sentence is written.

```ts cordis-catalog
/**
 * Read the language now in use.
 * @returns `zh` for a Chinese interface, otherwise `en`, the fallback of every language pack.
 */
current(): BuiltInLocaleId
```

Source: [`packages/client/locale/src/index.ts`](../../packages/client/locale/src/index.ts)

<a id="ctxmcpcontroller--mcpcontroller"></a>

### `ctx.mcpController` — `McpController`

Host service backing the generated `ctx.remote.mcp` namespace. Every method needs the owner session: a stdio server starts a command and OAuth tokens belong to the Host's credential store. No method returns a token, a header value or an environment value, and a connection's last error is sent with its credentials hidden. A draft configuration is parsed here and handed to the MCP client plugin, which validates it against its own schema.

```ts cordis-catalog
/**
 * List the configured servers with their connection state.
 * @returns servers in name order; each says which profile entry configures it and whether this page may remove it.
 * @throws RemoteError when the caller is not the owner or no MCP client is loaded.
 */
@Remote list(): McpServerView[]

/**
 * Try a draft server configuration without saving it or registering tools.
 * @param config - the MCP client plugin configuration to try; a stdio draft starts its command.
 * @returns the tools found and the protocol era, or the connection failure as a result.
 * @throws RemoteError `mcp/rejected` when the draft is malformed or no MCP client is loaded to test it.
 */
@Remote async test(config: Record<string, JsonValue>): Promise<McpTestView>

/**
 * Drop the live connection of one server and connect again with a full retry budget.
 * @param server - configured server name.
 * @throws RemoteError `mcp/rejected` when the server is unknown or cannot be reconnected.
 */
@Remote async reconnect(server: string): Promise<void>

/**
 * Start an OAuth sign-in.
 * @param server - configured server name.
 * @returns `authorized` when stored tokens already work, else the URL to open for consent.
 * @throws RemoteError `mcp/rejected` when the server does not use OAuth or discovery fails.
 */
@Remote async oauthBegin(server: string): Promise<McpOAuthBeginView>

/**
 * Finish a sign-in from the authorization callback.
 * @param server - configured server name.
 * @param code - authorization code the callback carried.
 * @param state - state value the callback carried.
 * @param iss - issuer parameter, when the callback carried one.
 * @throws RemoteError `mcp/rejected` when the exchange fails or the state does not match a started sign-in.
 */
@Remote async oauthComplete(server: string, code: string, state: string, iss: string | undefined): Promise<void>

/**
 * Finish the sign-in whose in-flight `state` matches a browser callback. The Host callback route calls this; it
 * is not a Remote, and Connection admits only the owner session to that route.
 * @param code - authorization code the callback carried.
 * @param state - state value the callback carried.
 * @param iss - issuer parameter, when the callback carried one.
 * @returns the name of the server that is now signed in.
 * @throws Error when no OAuth server has a sign-in in flight with that state, or the exchange fails.
 */
async completeCallback(code: string, state: string, iss: string | undefined): Promise<string>

/**
 * Read whether tokens are held for one server and what they cover.
 * @param server - configured server name.
 * @returns sign-in state, granted scope and expiry; never a token.
 * @throws RemoteError `mcp/rejected` when the server does not use OAuth.
 */
@Remote async oauthStatus(server: string): Promise<McpOAuthStatusView>

/**
 * Revoke the tokens at the authorization server where supported, then forget them locally.
 * @param server - configured server name.
 * @returns whether the server revoked them, with the reason when it did not.
 * @throws RemoteError `mcp/rejected` when the server does not use OAuth.
 */
@Remote async oauthRevoke(server: string): Promise<McpOAuthRevokeView>

/**
 * Add a local server to the profile and start it. The entry is `mcp-<serverName>`; a failed start leaves the
 * profile as it was.
 * @param config - MCP client plugin configuration with a unique `serverName`.
 * @returns the new server as the list shows it.
 * @throws RemoteError `mcp/rejected` when the name is taken, the draft is malformed or the entry fails to start.
 */
@Remote async addServer(config: Record<string, JsonValue>): Promise<McpServerView>

/**
 * Remove a server the profile patch added, and stop it. Servers from bundles are turned off through plugin management.
 * @param server - configured server name.
 * @throws RemoteError `mcp/rejected` when the profile patch inserted no entry for that server.
 */
@Remote async removeServer(server: string): Promise<void>
```

Source: [`packages/api/settings-controller/src/mcp.ts`](../../packages/api/settings-controller/src/mcp.ts)

<a id="ctxmemberpreferences--memberpreferences"></a>

### `ctx.memberPreferences` — `MemberPreferences`

Service over the `member_preferences` domain; every write is atomic and emits one change.

```ts cordis-catalog
/**
 * Read one member's preferences; a member with no record reads the defaults at revision 0.
 * @param principalId - member.
 * @returns the current view.
 */
get(principalId: string): MemberPreferencesView

/**
 * Start members who have stored nothing from Host-wide appearance values. The first write of any preference stores
 * them with the member's profile; {@link reset} still returns to the built-in appearance.
 * @param read - reads the current Host-wide values; called on each read and first write.
 * @returns the disposer that returns new members to the built-in appearance.
 */
registerStartingAppearance(read: () => AppearancePatch): () => void

/**
 * Merge a patch into the member's profile.
 * @param principalId - member.
 * @param patch - fields to change.
 * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
 * @returns the view after the write.
 * @throws MemberPreferencesError `conflict` for a stale revision, `invalid` for a rejected value or unknown custom theme slot.
 */
update(principalId: string, patch: MemberProfilePatch, expectedRevision?: number): Promise<MemberPreferencesView>

/**
 * Return appearance to the defaults; custom themes, reply language, quiet hours, and region stay.
 * @param principalId - member.
 * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
 * @returns the view after the write.
 */
reset(principalId: string, expectedRevision?: number): Promise<MemberPreferencesView>

/**
 * Create a custom theme, or replace the spec and name of an existing one.
 * @param principalId - member.
 * @param input - `id` selects an existing theme; omit to create.
 * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
 * @returns the saved theme and the view after the write.
 * @throws MemberPreferencesError `invalid`, `theme-not-found`, or `theme-name-taken`.
 */
async saveTheme( principalId: string, input: { id?: string; name: string; spec: ThemeSpec }, expectedRevision?: number, ): Promise<{ theme: CustomTheme; view: MemberPreferencesView }>

/**
 * Delete a custom theme; a mode slot that used it returns to the built-in theme for its side.
 * @param principalId - member.
 * @param id - theme id.
 * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
 * @returns the view after the write.
 * @throws MemberPreferencesError `theme-not-found`.
 */
deleteTheme(principalId: string, id: string, expectedRevision?: number): Promise<MemberPreferencesView>
```

Source: [`packages/settings/member-preferences/src/service.ts`](../../packages/settings/member-preferences/src/service.ts)

<a id="ctxmemberpreferencescontroller--memberpreferencescontroller"></a>

### `ctx.memberPreferencesController` — `MemberPreferencesController`

Host service backing the generated `ctx.remote.memberPreferences` namespace. Only the owner Peer reaches it; stale revisions report `member-preferences/conflict` so the page re-reads instead of treating the write as invalid.

```ts cordis-catalog
/**
 * Read the caller's preferences.
 * @returns appearance, themes, reply language, quiet hours, region, and the revision.
 * @throws RemoteError when the service is absent or the caller is not the owner.
 */
@Remote get(): MemberPreferencesView

/**
 * Merge a patch into the caller's preferences.
 * @param patch - fields to change.
 * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
 * @returns preferences after the write.
 * @throws RemoteError `member-preferences/conflict` for a stale revision, `member-preferences/rejected` for any other refusal.
 */
@Remote update(patch: MemberProfilePatch, expectedRevision: number | undefined): Promise<MemberPreferencesView>

/**
 * Return the caller's appearance to the defaults.
 * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
 * @returns preferences after the write.
 * @throws RemoteError as {@link update}.
 */
@Remote reset(expectedRevision: number | undefined): Promise<MemberPreferencesView>

/**
 * Create or replace one custom theme.
 * @param theme - `id` replaces that theme; omit it to create.
 * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
 * @returns the stored theme and preferences after the write.
 * @throws RemoteError as {@link update}.
 */
@Remote saveTheme(theme: { id?: string; name: string; spec: ThemeSpec }, expectedRevision: number | undefined): Promise<SavedTheme>

/**
 * Delete one custom theme; a mode slot using it returns to the built-in theme.
 * @param id - theme id.
 * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
 * @returns preferences after the write.
 * @throws RemoteError as {@link update}.
 */
@Remote deleteTheme(id: string, expectedRevision: number | undefined): Promise<MemberPreferencesView>
```

Source: [`packages/api/settings-controller/src/member-preferences.ts`](../../packages/api/settings-controller/src/member-preferences.ts)

<a id="ctxpluginconfigcontroller--pluginconfigcontroller"></a>

### `ctx.pluginConfigController` — `PluginConfigController`

Host service backing the generated `ctx.remote.pluginConfig` namespace. Values leave through the schema's `role('secret')` redaction, so a secret field crosses in the write direction only; the page learns whether one is set.

```ts cordis-catalog
/**
 * List the profile entries whose configuration a page can edit.
 * @returns active entries with a unique profile id, in load order.
 * @throws RemoteError when the caller is not the owner or the configuration editor is absent.
 */
@Remote list(): PluginConfigEntryView[]

/**
 * Describe one entry for the configuration form.
 * @param id - profile entry id from {@link list}.
 * @returns the schema, the inherited, override and effective layers, and the keys a higher layer overrides.
 * @throws RemoteError `plugin-config/not-found` when no active entry has that id.
 */
@Remote describe(id: string): PluginConfigView

/**
 * Edit top-level keys of one entry's configuration and apply them through the Loader.
 * @param id - profile entry id from {@link list}.
 * @param set - keys to give a new value; a secret field is written here and never read back.
 * @param unset - keys to return to the layer beneath the profile.
 * @returns the entry as {@link describe} shows it after the edit.
 * @throws RemoteError `plugin-config/rejected` when the schema refuses the result, a home patch or overlay
 *   overrides it, or the plugin fails to restart with it; the profile then stays as it was.
 */
@Remote async edit(id: string, set: Record<string, JsonValue>, unset: string[]): Promise<PluginConfigView>
```

Source: [`packages/api/settings-controller/src/plugin-config.ts`](../../packages/api/settings-controller/src/plugin-config.ts)

<a id="ctxsettings--settingsforms"></a>

### `ctx.settings` — `SettingsForms`

Project Config schemas into forms and own optional instance-level UI policy.

```ts cordis-catalog
/** Register the calling plugin instance's page policy without changing its Config.
 * @param presentation Automatic-page policy for this instance; `auto` defaults to true.
 * @param owner Plugin instance the policy belongs to; defaults to the calling fiber.
 * @returns Disposer; register it with the calling plugin's effects.
 * @throws If this instance already has a registered policy.
 */
configure(presentation: { auto?: boolean }, owner: Fiber = this.ctx.fiber): () => void

/** Locate the profile patch for native editing.
 * @returns The existing profile patch path.
 */
prepareDocument(): Promise<string>

/** Read active plugin schemas and their live values.
 * @param options Redaction required for remote callers.
 * @returns Forms keyed by unique profile entry ids.
 */
describe(options?: SettingsDescribeOptions): SettingsDescriptor[]

/** Merge editable fields into an entry's config.
 * @param ns Profile entry id.
 * @param patch Fields to merge.
 * @param expectedRevision Revision returned by describe.
 */
async update(ns: string, patch: object, expectedRevision?: number): Promise<void>

/** Reset all live fields, then set the supplied fields; ordinary config is preserved.
 * @param ns Profile entry id.
 * @param section Complete form values.
 * @param expectedRevision Revision returned by describe.
 */
async replace(ns: string, section: object, expectedRevision?: number): Promise<void>

/** Apply field edits without restating redacted secrets; unsetting an array index removes its element.
 * @param ns Profile entry id.
 * @param ops Ordered form edits.
 * @param expectedRevision Revision returned by describe.
 */
async mutate(ns: string, ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<void>
```

Source: [`packages/settings/settings/src/index.ts`](../../packages/settings/settings/src/index.ts)

<a id="ctxsettingscontroller--settingscontroller"></a>

### `ctx.settingsController` — `SettingsController`

Host service backing the generated `ctx.remote.settings` namespace. Every remote read uses `redactSecrets: true`, so a `role('secret')` field cannot ride a response. Writes expose the settings service's merge, replacement, and path-addressed operations, and classify every provider refusal as `settings/conflict` or `settings/rejected` with the service's message.

```ts cordis-catalog
/**
 * Describe every registered namespace for a configuration page: redacted
 * layered values plus the serialized schema the page renders its form from.
 * @returns provider writability, local-document presence, and one view per namespace.
 * @throws RemoteError when no settings provider is mounted.
 */
@Remote describe(): SettingsDescribeValue

/**
 * Merge a patch into one namespace's stored user section.
 * @param ns - namespace key to write.
 * @param patch - fields to merge into the user section.
 * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
 * @returns the namespace's redacted view after the write.
 * @throws RemoteError when the request is invalid, no provider is mounted, or the provider refuses the write.
 */
@Remote update( ns: string, patch: Record<string, JsonValue>, expectedRevision: number | undefined, ): Promise<SettingsNamespaceView>

/**
 * Replace one namespace's stored user section wholesale.
 * @param ns - namespace key to write.
 * @param section - complete replacement user section.
 * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
 * @returns the namespace's redacted view after the write.
 * @throws RemoteError when the request is invalid, no provider is mounted, or the provider refuses the write.
 */
@Remote replace( ns: string, section: Record<string, JsonValue>, expectedRevision: number | undefined, ): Promise<SettingsNamespaceView>

/**
 * Apply path-addressed edits to one namespace's user section, resolved against
 * the section as stored rather than against whatever the caller last read,
 * then answer with that namespace's new redacted view.
 * @param ns - namespace key to write.
 * @param ops - the edits to apply, in order.
 * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
 * @returns the namespace's redacted view after the write.
 * @throws RemoteError when the request is invalid, no provider is mounted, or the provider refuses the write.
 */
@Remote async mutate( ns: string, ops: SettingsPathOpView[], expectedRevision: number | undefined, ): Promise<SettingsNamespaceView>

/**
 * Materialize the provider-owned settings document and open it in a native text editor.
 * @param signal - caller lifetime; abort terminates preparation or the native command.
 * @returns confirmation after the native opener accepts the document.
 * @throws RemoteError when no document exists, preparation fails, or opening fails.
 */
@Remote async openSettingsDocument(signal: AbortSignal): Promise<SettingsDocumentOpenValue>
```

Source: [`packages/api/settings-controller/src/index.ts`](../../packages/api/settings-controller/src/index.ts)

<a id="member-preferences-events"></a>

### `member-preferences/*` events

<a id="member-preferenceschanged--emit"></a>

#### `member-preferences/changed` — emit

One member's preferences changed durably.

```ts cordis-catalog
/**
 * One member's preferences changed durably.
 * @param change - member and new revision; clients re-read through the Remote.
 * @mode emit
 */
'member-preferences/changed'(change: MemberPreferencesChange): void
```

Source: [`packages/settings/member-preferences/src/types.ts`](../../packages/settings/member-preferences/src/types.ts)

<a id="settings-events"></a>

### `settings/*` events

<a id="settingsdocument-updated--emit"></a>

#### `settings/document-updated` — emit

One profile entry's form values, availability, or page policy changed. Form clients re-read its schema, resolved values, and revision.

```ts cordis-catalog
/**
 * One profile entry's form values, availability, or page policy changed.
 * Form clients re-read its schema, resolved values, and revision.
 * @param ns Profile entry id.
 * @param revision The entry's new revision.
 * @mode emit
 */
'settings/document-updated'(ns: SettingsNamespace, revision: number): void
```

Source: [`packages/settings/settings/src/types.ts`](../../packages/settings/settings/src/types.ts)
<!-- END GENERATED cordis-surface -->
