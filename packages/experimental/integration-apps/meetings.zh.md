# 会议、语音与 WebRTC

[English](meetings.md) | 中文

在插件页选择服务并填写 HTTPS API 地址。每个 Jitsi 或 LiveKit 房间使用独立连接。连接检查只调用下文列出的第一项读取操作，其他接口可能另需授权。仅向有权查看参会信息的成员开放连接。各项操作只使用服务器元数据，不采集音视频、不加入通话、不发送邀请，也不启动录制。

## Jitsi Meet

通过经过身份验证的私有 HTTPS 网关访问 [Jitsi 的 Prosody mod_muc_size 插件](https://github.com/jitsi/jitsi-meet/blob/master/resources/prosody-plugins/mod_muc_size.lua)。填写网关令牌、基础域名（如 `meet.example.org`）、正在使用的房间名和可选的租户子域名。网关必须核验房间访问权限。如果 Prosody 还要求房间 JWT，由网关在内部提供。请勿公开 Prosody 端口。普通入会链接无法处理这些请求。

- `room.occupancy` 通过 `GET /room-size` 读取人数。房间不存在时返回 404，连接检查失败。请确认会议正在进行后再连接。
- `participants.list` 通过 `GET /room` 读取显示名，结果不含邮箱和 XMPP 标识。

## LiveKit

填写 [RoomService API](https://docs.livekit.io/reference/server/server-apis/) 的 HTTPS 根地址和服务器签发的[具备相应权限的 JWT](https://docs.livekit.io/frontends/reference/tokens-grants/)。只填写令牌，过期后更换。签名密钥留在签发服务器上。各项操作通过 JSON POST 调用 `/twirp/livekit.RoomService/` 下的接口。

| 操作 | 权限 | 结果 |
| --- | --- | --- |
| `rooms.list` | `roomList` | ListRooms 返回指定房间的人数与录制状态。空列表表示未返回匹配的活动房间。 |
| `participants.list` | 该房间的 `roomAdmin` | ListParticipants 返回显示名、轨道数和静音轨道数。缺少显示名时使用参与者身份标识。 |
| `rooms.create` | `roomCreate` | CreateRoom 只接受配置的房间名和正整数 `maxParticipants`。预览显示房间名和申请的人数上限。已有房间可能沿用原上限，结果显示服务端返回的值，零表示采用服务器默认设置。 |

创建房间是写入操作，按默认规则需要批准。托管服务可能计费，仅允许免费服务的策略会阻止此连接。若网关未收到回执，请先检查房间状态再决定是否重试。

## 通过 MediaMTX 查看 WebRTC

通过 HTTPS Basic 认证连接 [MediaMTX 控制接口](https://mediamtx.org/docs/references/control-api)，账号需有 [API 权限](https://mediamtx.org/docs/usage/authentication)。也可使用受保护网关的访问令牌。建议网关只允许以下两个 GET 接口。服务器须支持 `/v3/webrtc/sessions`。此接口看不到未经过 MediaMTX 的浏览器连接。

- `sessions.list` 读取 `/v3/webrtc/sessions/list`，可传从零开始的 `page`。返回观看端和推流端的连接状态与丢包数。
- `sessions.get` 使用列表返回的会话 UUID 读取 `/v3/webrtc/sessions/get/{id}`。服务器未报告的流量、丢包、抖动和丢帧指标返回 null。结果不含网络地址、候选连接信息和查询字符串。

## Mumble

通过要求身份验证的 HTTPS 网关读取 [Channel Viewer Protocol](https://www.mumble.info/documentation/developer/channel-viewer-protocol/) 服务导出的嵌套 JSON。填写网关令牌和资源文件名（如 `cvp.json`）。目录前缀写在服务器地址内。数据新鲜度取决于导出服务。此接入不支持语音端口直连、Ice、XML 和 JSONP。

- `channels.list` 返回根频道及各级子频道和各自直接连接的用户数。
- `users.list` 可按数字 `channelId` 筛选，返回用户名、静音、闭听和禁止发言状态，不含 IP 地址或用户备注。

连接限制响应字节数和结果行数。仅 MediaMTX 列表支持查询后续页。
