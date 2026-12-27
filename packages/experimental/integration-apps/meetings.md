# Meetings, voice and WebRTC

English | [中文](meetings.zh.md)

Choose a service under Plugins and enter its HTTPS API address. Use a separate connection for each Jitsi or LiveKit room. The connection check runs the first read listed for that service. Other routes may require additional permissions. Limit connection access to people who can see the attendance data. The operations use server metadata only. They do not capture media, join a call, send invitations, or start recordings.

## Jitsi Meet

Use a private, authenticated HTTPS gateway to [Jitsi’s Prosody mod_muc_size plugin](https://github.com/jitsi/jitsi-meet/blob/master/resources/prosody-plugins/mod_muc_size.lua). Supply the gateway bearer token, base domain such as `meet.example.org`, active room name, and optional tenant subdomain. The gateway must authorize access to that room. If Prosody requires its own room JWT, the gateway must supply it internally. Keep Prosody ports private. An ordinary meeting link cannot serve these requests.

- `room.occupancy` reads the participant count from `GET /room-size`. An absent room returns 404 and fails the check. Verify the room is active before reconnecting.
- `participants.list` returns display names from `GET /room`. The result excludes email addresses and XMPP identifiers.

## LiveKit

Use the HTTPS root of the [RoomService API](https://docs.livekit.io/reference/server/server-apis/) and a server-issued [JWT with the required grants](https://docs.livekit.io/frontends/reference/tokens-grants/). Enter the token alone and replace it when it expires. Keep signing keys on the issuing server. These operations use JSON POSTs under `/twirp/livekit.RoomService/`.

| Operation | Grant | Result |
| --- | --- | --- |
| `rooms.list` | `roomList` | Participant count and recording state from ListRooms for the configured room. An empty list means the service returned no matching active room. |
| `participants.list` | `roomAdmin` for that room | ListParticipants display names, falling back to participant identity, plus track and muted track counts. |
| `rooms.create` | `roomCreate` | CreateRoom accepts only the configured name and a positive `maxParticipants`. The preview names the room and requested limit. Existing rooms may retain their original capacity. The response reports the server limit, where zero means the server default. |

Creation is a write that asks for approval under the default rule. Hosting may incur charges, so the free-only policy blocks this connection. If the gateway loses the response, check the room before retrying.

## WebRTC via MediaMTX

Connect to the [MediaMTX Control API](https://mediamtx.org/docs/references/control-api) using HTTPS Basic authentication with [API permission](https://mediamtx.org/docs/usage/authentication) or a bearer token for an authenticated gateway. Restrict the gateway to the two GET routes below. The server must support `/v3/webrtc/sessions`. Browser peer connections outside MediaMTX are invisible to this API.

- `sessions.list` reads `/v3/webrtc/sessions/list` with an optional zero-based `page`. It reports readers and publishers, connection state and packet loss.
- `sessions.get` takes a session UUID from the list and reads `/v3/webrtc/sessions/get/{id}`. Unavailable traffic, loss, jitter and discarded frame counters return null. Results omit network addresses, connection candidates and query strings.

## Mumble

Point an authenticated HTTPS gateway at a [Channel Viewer Protocol](https://www.mumble.info/documentation/developer/channel-viewer-protocol/) provider exporting nested JSON. Enter its bearer token and the resource filename, such as `cvp.json`. Put any directory prefix in the server address. The adapter reads that file, so freshness follows the provider. Raw voice ports, Ice, XML and JSONP are unsupported.

- `channels.list` includes the root and nested channels with direct user counts.
- `users.list` accepts an optional numeric `channelId` and reports names, mute, deafen and suppression flags. The result excludes IP addresses and user comments.

The connection limits response bytes and returned rows. Only the MediaMTX list supports requesting later pages.
