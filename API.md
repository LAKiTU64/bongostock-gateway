# HTTP API

JSON 接口默认使用以下请求头；媒体接口和自选管理接口的其他鉴权方式见对应章节：

```http
Authorization: Bearer <BONGOSTOCK_TOKEN>
Content-Type: application/json
```

服务不会记录请求正文或 Authorization。证券代码统一使用 `SH`、`SZ`、`HK` 前缀加 6 位数字，或 `US` 加 1～16 位大写字母/数字/`.`/`_`/`-`；分时和 5 日接口只支持 A 股 `SH`/`SZ`。

## 兼容 BongoStock 的接口

### `GET /v1/capabilities`

返回协议和扩展能力：

```json
{
  "protocol": "bongostock-market-v1",
  "quotes": true,
  "search": true,
  "trends": ["intraday", "five-day"],
  "klines": ["day"],
  "news": {
    "enabled": true,
    "provider": "mx-news-search",
    "scopes": ["market", "briefing", "security"],
    "sorts": ["default", "newest", "oldest"],
    "timeRanges": ["1d", "3d", "7d", "all"],
    "depths": ["compact", "standard", "extended"]
  },
  "stockApi": {
    "sources": ["auto", "tencent", "sina", "eastmoney"],
    "methods": ["getStock", "getStocks", "searchStocks", "getKlines", "inspectStock"],
    "periods": ["day", "week", "month"],
    "adjusts": ["none", "qfq", "hfq"]
  }
}
```

未配置 `MX_APIKEY` 时 `news.enabled=false`，其他行情能力不受影响。

### `POST /v1/news/search`

资讯只通过 Gateway 服务端调用东方财富妙想，客户端不直连上游。请求示例：

```json
{
  "scope": "market",
  "preset": "overview",
  "timeRange": "3d",
  "sort": "default",
  "depth": "standard",
  "types": ["news", "announcement", "report", "external"]
}
```

个股资讯增加：

```json
{
  "scope": "security",
  "preset": "latest",
  "security": { "code": "SZ000858", "name": "五粮液" },
  "timeRange": "7d",
  "sort": "newest",
  "depth": "extended"
}
```

也可以传入最长300字符的完整 `query`。服务端负责检索词补全、扩展检索、严格时间过滤、默认/最新/最旧排序、类型过滤、去重和缓存。响应包含 `items`、`outOfRangeItems`、`stats` 和 `meta`。完整约定见 [`docs/NEWS_SEARCH_INTEGRATION.md`](docs/NEWS_SEARCH_INTEGRATION.md)。

### `POST /v1/quotes`

BongoStock 批量报价接口，固定使用自动数据源：

```json
{ "codes": ["SH000001", "SZ399001"] }
```

响应：`{ "quotes": [...] }`。

### `POST /v1/search`

请求：`{ "query": "588170" }`。响应：`{ "candidates": [{ "code": "SH588170", "name": "..." }] }`。

### `POST /v1/trends`

请求：`{ "code": "SH000001", "days": 1 }`，`days` 可为 `1` 或 `5`。响应：`{ "data": { "code", "name", "preClose", "points", "source" } }`。

### `POST /v1/klines`

请求：

```json
{
  "code": "SH000001",
  "period": "day",
  "count": 30,
  "adjust": "none"
}
```

响应：`{ "klines": [...] }`。BongoStock 当前只使用 `period=day`，扩展接口支持 `day`、`week`、`month`。

## stock-api 风格扩展

### `POST /v1/stock`

对应 `stocks.<source>.getStock`：

```json
{ "code": "SH600519", "source": "auto" }
```

响应：`{ "stock": { "code", "name", "percent", "now", "low", "high", "yesterday", "source" } }`。

### `POST /v1/stocks`

对应 `stocks.<source>.getStocks`：

```json
{ "codes": ["SH600519", "SZ000651"], "source": "tencent" }
```

响应：`{ "stocks": [...] }`。

### `POST /v1/inspect`

对应 `stocks.<source>.inspectStock`：

```json
{ "code": "SH600519", "source": "auto" }
```

`source=auto` 会返回自动兜底过程及各数据源状态；指定单一数据源时只检查该源。

### `source`

所有扩展接口的 `source` 默认为 `auto`，可选：

- `auto`：按 `tencent → sina → eastmoney` 兜底；
- `tencent`；
- `sina`；
- `eastmoney`。

服务端缓存键包含数据源、代码、周期、复权方式和数量，避免不同请求互相污染。

## 信息流与媒体

JSON 接口使用 `Authorization: Bearer <token>`。`/v1/media/*` 另允许 query `token`，供 `<img>` / `<video>` 请求；自选管理接口可使用 `bs_session` Cookie。B 站账号接口只接受 Bearer。所有媒体地址由服务端解析，不接受客户端传入任意 URL。

### `GET /v1/feeds`

```text
GET /v1/feeds?source=bili&page=1&size=20
```

| 参数 | 说明 |
| --- | --- |
| `source` | `rcmd` 推荐、`weekly` 每周必看、`rank` 排行、`dynamic` 关注视频；兼容 `bili` 热门（默认）、`v2ex` 热门 |
| `page` | 1～50，默认 1；V2EX 无分页；关注视频还需传游标 |
| `size` | 1～50，默认 20；上游可能返回不足此数量，是否继续以 `hasMore` 为准 |
| `cursor` | 上一页响应的 `nextCursor`，关注视频加载下一页时原样传回；最长 512 字符 |
| `refresh` | `1` 表示跳过缓存，清除当前来源的分页缓存并重新请求 |

```json
{
  "items": [
    {
      "id": "bili:BV1rg1FzvEiP",
      "source": "bili",
      "title": "示例标题",
      "url": "https://www.bilibili.com/video/BV1rg1FzvEiP",
      "cover": "/v1/media/cover?bvid=BV1rg1FzvEiP",
      "author": "UP主",
      "stat": "71.5万播放",
      "durationSec": 622,
      "publishedAt": "2026-11-24T15:27:53.000Z",
      "bvid": "BV1rg1FzvEiP",
      "cid": 43881663690
    }
  ],
  "source": "bili",
  "page": 1,
  "size": 20,
  "hasMore": true,
  "cached": false,
  "retrievedAt": "2026-11-25T03:20:11.000Z"
}
```

`cover` 指向本网关，客户端拼上自己的 baseUrl 即可，不需要知道上游域名。V2EX 条目没有 `cover` / `bvid` / `cid`，且 `hasMore` 恒为 `false`（该接口一次固定给 10 条，没有翻页概念）。

列表缓存 10 分钟，可用 `BONGOSTOCK_FEED_CACHE_MS` 调整。推荐和关注缓存按登录凭据隔离。刷新会清除该来源的已缓存分页。

关注的响应可能包含 `nextCursor`；下一次请求同时传 `page=2&cursor=<nextCursor>`，之后依次递增 `page` 并更新游标。每周必看和排行对完整集合分页。`rank` 上游失败时回退热门，返回 `fallbackSource: "bili"` 和 `notice`；客户端应展示该提示，不能把回退内容当成真实排行榜。`cid` 可缺省，播放时由网关查询。

### B 站账号

| 接口 | 响应 |
| --- | --- |
| `GET /v1/bili/qrcode` | `{ "key": "...", "url": "https://..." }`；客户端根据 `url` 本地生成二维码 |
| `GET /v1/bili/qrcode/poll?key=...` | `{ "status": "waiting\|scanned\|success\|expired" }`，可带 `message` |
| `GET /v1/bili/status` | `{ "logged": false }` 或 `{ "logged": true, "nickname": "...", "mid": "123", "revision": "..." }`；`nickname` 可省略 |
| `DELETE /v1/bili/session` | `{ "ok": true }`；清除本网关保存的凭据，不代表注销 B 站其他会话 |

上述账号接口仅允许 Bearer 鉴权。轮询建议每 2.5 秒一次，前次完成后再安排下次；成功、过期、错误或关闭弹窗后停止。登录成功时服务端保存 Cookie，客户端不接收 Cookie。会话文件由 `BONGOSTOCK_BILI_SESSION_FILE` 指定，默认 `/var/lib/bongostock-gateway/bili-session.json`，权限 `600`。同一网关共用一个账号。

未登录或登录失效的关注请求返回 `409` 并提示重新扫码。上游网络错误返回 `502`，不会被伪装成退出登录。

`mid` 是经 B 站 nav 接口验证的正整数十进制字符串，不从 Cookie 中推断。`revision` 是服务端随机生成的不透明会话代际，不包含凭据；同账号重新登录、退出、检测到凭据文件内容变更、进程重启都会使旧代际失效。客户端不得解析或持久依赖其格式。旧网关不提供 `mid` / `revision` 时，客户端应退回设备本地记录。生成新二维码或退出后，旧二维码及迟到的轮询结果不能写入登录凭据；重启后也需要重新生成二维码。

### `GET /v1/bili/history?mid=123&revision=...`

账号观看历史仅接受 Bearer，不接受媒体 query token 或自选管理 Cookie。必须携带最近一次 `/v1/bili/status` 返回的 `mid` 和 `revision`。可选 `cursor` 只能使用上一页的 `nextCursor`，最大 1024 字符；游标由服务端签名并绑定账号和代际，不能跨账号、跨登录或跨网关重用。未知或重复查询参数返回 `400`。

```json
{
  "mid": "123",
  "revision": "opaque-session-generation",
  "items": [{
    "bvid": "BV1xx411c7mD",
    "cid": 12,
    "title": "视频标题",
    "author": "作者",
    "page": 2,
    "partTitle": "第二 P",
    "positionSec": 25,
    "completed": false,
    "watchedAtMs": 1789999999000,
    "durationSec": 200,
    "cover": "/v1/media/cover?bvid=BV1xx411c7mD"
  }],
  "hasMore": true,
  "nextCursor": "opaque-signed-cursor"
}
```

上游固定为 `https://api.bilibili.com/x/web-interface/history/cursor`，使用 `type=archive`、`ps=20` 和完整的 `max/business/view_at` 游标。只返回具有有效 bvid、cid、分 P 信息和时间的普通视频条目；非视频和无效条目会被过滤。上游原始列表为空或游标不再推进时结束。过滤后 `items` 为空但 `hasMore=true` 时仍可继续下一页。业务码非零不作为空列表成功返回。

`progress=-1` 按社区接口惯例映射为 `completed=true, positionSec=0`；该标记的真实账号行为仍需只读验证。`durationSec` 是上游视频总时长，仅供列表展示，不能用于分 P 续播校验，也不据此推断完成状态。`cover` 永远是本网关的相对路径，不返回外部封面地址。云端历史不替代本地逐 P 断点；离线、未登录和上报失败时由客户端保留本地记录。

### `POST /v1/bili/progress`

仅接受 Bearer 和 `Content-Type: application/json`，不接受查询参数。正文上限为 4 KiB（若全局上限更低则取更低者）；不接受额外字段，尤其不能由客户端指定 Cookie、CSRF 或上游 URL。

```json
{
  "mid": "123",
  "revision": "opaque-session-generation",
  "bvid": "BV1xx411c7mD",
  "cid": 12,
  "positionSec": 25.9,
  "realtimeSec": 13.7,
  "completed": false,
  "startTs": 1789999970
}
```

- `positionSec` / `realtimeSec` 必须是有限非负数，不超过 JavaScript 安全整数上界；`realtimeSec` 是本次该 P 会话实际播放的墙钟秒数，不是播放位置，也不因倍速增加。
- `cid` 必须是安全正整数；`completed` 必须是布尔值；`startTs` 是本次该 P 播放会话开始的正整数 Unix 秒时间戳，最多允许比网关时间快五分钟。
- 服务端验证账号后捕获不可变凭据快照，以表单调用固定的 `https://api.bilibili.com/x/click-interface/web/heartbeat`：`type=3`、`played_time=(completed ? -1 : floor(positionSec))`、`realtime=floor(realtimeSec)`、`start_ts=startTs`，并使用快照 Cookie 中的 `bili_jct` 作为 `csrf`。
- 成功返回 `{ "ok": true }`。上报仅尝试一次，不自动重试副作用。请求期间换号会返回 `409`；已经送达上游的上报无法撤回，但绝不会改用新账号凭据重发。
- nav、历史和心跳请求均设有限时，包含响应体 JSON 读取。Cookie / CSRF 只保留在网关，响应和请求日志不包含这些凭据。

历史与进度接口的错误体均为 `{ "error": "..." }`：`400` 参数错误，`401` 仅表示网关 Bearer 错误，`403` 表示 B 站未登录、登录过期或 CSRF 缺失/失效，`409` 表示账号或代际不匹配、请求中会话变化，`413` 表示正文过大，`501` 表示服务未启用，`502` 表示上游网络、HTTP、JSON 或其他业务错误（包括上游 HTTP 401）。这两条接口使用社区记录的网页 API，不是官方稳定开放接口；mock 测试不代表真实账号跨设备同步已验收。不提供历史删除或批量导入旧记录。

### `GET /v1/bili/parts?bvid=BV1rg1FzvEiP`

返回同一视频的全部选集，仅接受 Bearer 鉴权，不接受 query token 或自选管理 Cookie：

```json
{
  "bvid": "BV1rg1FzvEiP",
  "parts": [{ "cid": 43881663690, "page": 1, "title": "第一 P", "durationSec": 622 }]
}
```

`page` 从 1 开始，按序返回；单 P 视频也返回一个元素。元数据来自 B 站 pagelist，使用网关保存的账号 Cookie，按账号隔离缓存，不包含 CDN 直链或凭据。参数错误返回 400，未配置媒体服务返回 501，上游异常或无有效选集返回 502。选集接口具有有限超时，不影响视频长流。

### `GET /v1/media/stream`

代理 B站视频字节流，支持 `Range` 透传，供 `<video>` 直接播放：

```text
GET /v1/media/stream?bvid=BV1rg1FzvEiP&cid=43881663690&qn=16
Range: bytes=0-2047
```

| 参数 | 说明 |
| --- | --- |
| `bvid` | 必须是 `BV` 加 10 位字母数字 |
| `cid` | 可选，正整数；缺省时网关按 `bvid` 查询视频分段 |
| `qn` | `16`（360P，默认）、`32`、`64`。未登录时 B站实际只提供 360P 与 720P，请求 480P 会被降级 |

响应透传上游的 `Content-Type`、`Content-Length`、`Content-Range`、`Accept-Ranges`。带 `Range` 时返回 `206`，否则 `200`。

实现要点：

- 走 `fnval=1`（单文件 mp4），不涉及 DASH 分片与 MSE 拼接；多 P 是同一 bvid 下不同 cid 的选集，各 P 独立请求。若某个 cid 返回多个 `durl` 媒体分段，明确返回 502，不截取第一段冒充完整视频；
- 直链带时效签名，服务端缓存 30 分钟（`BONGOSTOCK_MEDIA_CACHE_MS`）；上游返回 403/404 时会丢弃缓存并重取一次，不把过期地址透给播放器；
- 字节流不落内存，直接 pipe 给客户端；
- 客户端断开时同步断开上游，避免服务端继续空拉流量；
- **刻意不套请求超时**——行情那套 8 秒超时会把正在播放的视频从中间掐断。

### `GET /v1/media/cover`

```text
GET /v1/media/cover?bvid=BV1rg1FzvEiP
```

按 `bvid` 代理封面图。服务端校验 `bvid` 后自行向上游查地址，并附加 `@336w_190h_1c.webp` 压缩参数——实测同一张封面从 134 KB 降到 11 KB。响应 `Content-Type` 通常为 `image/webp`。

封面地址缓存 30 分钟；`/v1/feeds` 解析时会把封面地址顺手写进这份缓存，所以正常使用下封面请求不会额外打上游。

### 限流

`/v1/media/*` 使用独立计数桶，配额为 `rateLimitPerMinute × 20`，与行情请求互不影响。拖动进度条会产生多个 `Range` 请求，若共用行情配额会被误伤。

## 自选分组与自选股

数据保存在 `BONGOSTOCK_WATCHLIST_FILE` 指定的 JSON 文件（默认 `/var/lib/bongostock-gateway/watchlist.json`，权限 600）。结构仿照桌面客户端：`{ version, updatedAt, groups: [{ id, name, codes[] }], names: { code: 名称 } }`。`updatedAt` 为最近一次写入的服务器时间戳（毫秒，严格单调递增）；`names` 由服务端在添加股票时通过上游行情源自动解析，客户端无需自己维护名称。

### 备份与回滚（存档机制）

每次写入（增删分组/股票、replace 同步、restore 回滚）成功后，服务端都会把**新状态**存为一份快照，最多保留最近 10 份，写入伴生文件 `watchlist.backup.json`（与主文件同目录）。语义类似游戏存档：

- 快照记录的是**每次写入完成后的完整状态**（`groups + names + updatedAt`），新的在前；
- `restore` 把当前状态整体恢复到某个快照；
- 回滚本身也是一次写入，会生成新快照并推进 `updatedAt`——客户端凭 `since` 增量检查会自动拉到回滚后的数据，无需额外通知；
- 快照写入失败只记日志，不影响主数据（主文件永远是权威）。

排查回滚相关问题时，可直接调用这两个接口，或用 curl 读取/修改 `watchlist.backup.json` 观察快照内容。

### `GET /v1/watchlist/backups`

列出全部历史快照（最多 10 份，新的在前）：

```json
{
  "snapshots": [
    { "savedAt": 1755648000000, "updatedAt": 1755647990000, "groups": [...], "names": {...} },
    { "savedAt": 1755647900000, "updatedAt": 1755647890000, "groups": [...], "names": {...} }
  ]
}
```

### `POST /v1/watchlist/restore`

将自选数据整体回滚到指定快照。请求体携带目标快照的 `updatedAt`（取自 `/v1/watchlist/backups`）：

```json
{ "updatedAt": 1755647990000 }
```

响应为回滚后的完整状态（`updatedAt` 已推进）。快照不存在返回 `404`。

### `GET /v1/watchlist`

返回当前全部分组与名称映射：

```json
{
  "version": 1,
  "updatedAt": 1755648000000,
  "groups": [{ "id": "ab12cd34", "name": "自选股", "codes": ["SH600036", "SZ000858"] }],
  "names": { "SH600036": "招商银行" }
}
```

可带 `?since=<timestamp>` 做增量检查：当数据未变化时返回极小的 `{"unchanged": true, "updatedAt": ...}`，客户端据此跳过重复拉取。

### `POST /v1/watchlist/replace`

用请求中的 `groups` 整表覆盖当前自选数据（供客户端全量同步）。服务端会重新校验分组与代码、清理失效的名称映射，并尝试解析新代码的证券名称。响应为更新后的完整状态：

```json
{
  "groups": [{ "id": "ab12cd34", "name": "自选股", "codes": ["SH600036"] }]
}
```

可选 `baseUpdatedAt` 字段实现乐观锁：携带客户端上次同步的 `updatedAt`，若云端在此期间已被其他终端修改，返回 `409` 与最新状态，调用方应重新拉取后再合并，避免静默覆盖更新的云端数据。

### `POST /v1/watchlist/groups`

新建分组：`{ "name": "自选股" }`。分组名最长 20 字符、不可重名；最多 8 个分组。响应为更新后的完整状态。

### `DELETE /v1/watchlist/groups/{id}`

删除分组（至少保留一个分组）。响应为更新后的完整状态。

### `POST /v1/watchlist/groups/{id}/codes`

向分组添加证券：`{ "code": "600036" }`。支持 6 位纯数字（自动按沪深规则补齐 `SH`/`SZ`）或带前缀的 `SH600036`/`SZ000858`。同一证券可加入多个分组，但全部组合计最多 50 只去重证券。服务端解析并保存证券名称。响应为更新后的完整状态。

### `DELETE /v1/watchlist/groups/{id}/codes/{code}`

从分组移除证券。响应为更新后的完整状态。

### 自选管理页面

`GET /watchlist`（无鉴权）返回一个静态 HTML 管理页，用于增删查自选分组与股票。

两种进入方式：

**① 从客户端一键打开（推荐）**

客户端用系统浏览器打开 `GET /watchlist?t=<token>`，服务端校验通过后下发会话 cookie 并 302 到 `/watchlist`：

```http
HTTP/1.1 302 Found
Set-Cookie: bs_session=<sha256 派生值>; HttpOnly; SameSite=Lax; Path=/; Secure; Max-Age=2592000
Location: /watchlist
```

token 只在这一次请求的地址里出现，跳转后地址栏和浏览器历史里都是干净的 `/watchlist`。cookie 有效期 30 天，期间打开免输入。`Secure` 仅在 `X-Forwarded-Proto: https` 时添加。

**② 手动输入**

直接访问 `/watchlist`，在页面里填入与客户端相同的 Bearer Token。token 存在浏览器 localStorage 里。

**权限边界**：会话 cookie 只对 `/v1/watchlist` 与 `/v1/watchlist/*` 生效，访问行情等其他接口仍返回 401。cookie 里存的是 `sha256("bongostock-watchlist:" + token)`，不是 token 本身。

## 运维接口

### `GET /healthz`

无鉴权，仅供 Nginx、systemd 或监控探活使用：

```json
{ "ok": true }
```

## 错误状态

| 状态 | 含义 |
| --- | --- |
| 400 | JSON、代码、周期或参数无效（含自选分组/股票校验失败、restore 缺少有效 updatedAt） |
| 401 | Bearer Token 缺失或错误 |
| 403 | 账号历史/进度接口的 B 站登录或 CSRF 凭据失效 |
| 404 | 路径不存在、自选分组不存在或 restore 快照不存在 |
| 405 | HTTP 方法不支持 |
| 409 | 自选同步版本冲突；关注接口未登录；B 站身份/会话代际或二维码已变化 |
| 413 | 请求正文超过上限（进度接口 4 KiB，其余默认 64 KiB） |
| 429 | 超过每客户端每分钟请求限制 |
| 501 | 资讯服务未配置 / 自选服务未启用 / 信息流或媒体服务未启用 |
| 502 | 上游行情源不可用或返回无效数据 |
| 504 | 资讯上游请求超时 |
