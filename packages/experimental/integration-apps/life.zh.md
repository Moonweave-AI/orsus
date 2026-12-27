# 连接日常生活服务

[English](life.md) | 中文

这些连接通过 HTTP GET 读取数据。连接检查会请求应用页概览所显示的数据。连接设置中的条目上限可能缩短列表和预报天数。请仅向有权查看相关设备状态、位置或余额的成员和智能体授予访问权限。

- **Home Assistant** 使用实例地址和[长期访问令牌](https://developers.home-assistant.io/docs/api/rest/)。`states.list` 可按 `domain` 筛选已读取的状态。`states.read` 接受单个 `entity`，例如 `light.hall`。两者都返回实体 ID、状态和上次变更时间，不返回属性，也不调用设备服务。
- **EMQX** 使用[管理 API](https://docs.emqx.com/en/emqx/latest/guides/api.html) 和只读 API 密钥对。`subscriptions.list` 读取第一页，最多返回 100 条 [MQTT 订阅过滤器及其 QoS 等级](https://github.com/emqx/emqx/blob/master/apps/emqx_management/src/emqx_mgmt_api_subscriptions.erl)。可用 `topic` 精确匹配订阅。结果不含客户端标识和消息内容。MQTT 消息代理端口无法提供此管理 API。
- **Open-Meteo** 在连接检查时将保存的十进制度数经纬度发给[天气预报 API](https://open-meteo.com/en/docs)。调用 `forecasts.daily` 时，可通过 `location` 中的 `latitude` 和 `longitude` 指定其他地点。`days` 可设为 1 至 16，默认 7。日期采用预报地点的当地时间。概览注明来源 Open-Meteo，气温以摄氏度表示，降水量以毫米表示。请按[使用条款](https://open-meteo.com/en/terms)将公共服务用于非商业请求，其他用途请自行提供兼容服务器。
- **OpenStreetMap** 需要自建 [Nominatim](https://nominatim.org/release-docs/latest/api/Search/) 服务器。填写服务器根地址后，`database.status` 检查数据库运行状况，`places.search` 发送 `query` 字符串，最多返回 40 条结果。再分发结果时请保留 [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) 署名。[社区地理编码服务](https://operations.osmfoundation.org/policies/nominatim/)限制自动查询。
- **Actual Budget** 需要单独部署 [actual-http-api 桥接服务](https://github.com/jhonderson/actual-http-api)，且该服务须能在无需额外加密密码的情况下打开账本。填写桥接服务地址、API 密钥和一个账本同步 ID。`accounts.list` 读取未关闭账户的名称、已结算余额和当前余额。金额以最小货币单位的整数表示。结果不含交易明细，调用时无法切换账本。
