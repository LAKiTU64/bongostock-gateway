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
  "watchlist": true,
  "monitor": true,
  "search": true,
  "trends": ["intraday", "five-day"],
  "klines": ["day"],
  "analysis": { "kinds": ["trend", "finance"], "ai": false, "manual": true },
  "newsFeed": {
    "provider": "eastmoney",
    "sections": ["headlines", "wire"],
    "security": true,
    "article": true
  },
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

`watchlist` 是布尔值，`monitor` 仅在盯盘可用时返回 `true`。判断是否支持分段提醒，请检查[盯盘摘要](#星标盯盘)中是否有 `signal` 字段。`newsFeed` 为新版资讯，独立于旧版检索能力 `news`。未配置 `MX_APIKEY` 时 `news` 只返回 `{"enabled":false}`，不影响 `newsFeed`。该接口不检查上游连通性，也不表示 B 站已登录或支持视频详情、稍后再看。

### `POST /v1/analysis`

单只沪深 A 股分析，沿用账号 Bearer 鉴权及限流。不接受基金、指数、自定义提示词、网址、密钥或其他附加字段。`GET /v1/capabilities` 中的 `analysis.ai` 表示已配置 DeepSeek，不代表上游在线或有余额。

只在用户明确点击「分析」或「重新分析」时启动任务。`analysis.manual: true` 表示支持这套手动协议。旧客户端自动发送的 `interpret` 请求返回 400，不会触发搜索或生成。新版客户端遇到未声明手动协议的旧网关时，可读取数据，但不能请求新解读。

| 操作 | 请求示例（Content-Type: application/json） | 行为 |
| --- | --- | --- |
| 打开、刷新或重新进入 | `{"action":"facts","code":"SZ002086","kind":"trend"}` | 只读取数据、缓存的解读或进行中的状态。`kind` 也可为 `finance`。 |
| 点击分析 | `{"action":"analyze","code":"SZ002086","kind":"trend","revision":"<facts 返回的版本>"}` | 校验版本；有完整报告或有进行中的任务就复用，否则只启动一个任务。 |
| 点击重新分析 | `{"action":"reanalyze","code":"SZ002086","kind":"trend","revision":"<当前版本>","reportId":"<当前报告的标识>"}` | 仅当版本及当前报告同时匹配，才允许重新取材并生成；并发请求只启动一个任务，旧报告仍可读。 |
| 等待已有结果 | `{"action":"status","code":"SZ002086","kind":"trend","revision":"<同一版本>"}` | 最多等 12 秒。仍在分析时可继续查询，不会启动或重试任务。 |

均返回 `{ facts, revision, manual: true, state, review?, reason? }`。`revision` 是 64 位十六进制摘要。`state` 为 `disabled`（未配置，数据仍可用）、`available`（等待用户点击）、`pending`（思考中）、`ready`（已有可读解读）或 `failed`（保留数据，不自动重试）。切走或关闭页面不会撤回已发出的请求。连接中断时应先读 `facts`，不要重发 `analyze` 或 `reanalyze`。

`reason` 描述解读服务而不是网关账号：`unauthorized`、`balance`、`busy`、`unavailable` 分别表示上游鉴权、余额、限流和暂不可用；`timeout` 为生成超时，`invalid` 为上游响应异常，`empty` 为未返回正文，`limit` 为达到输出上限仍无正文，`interrupted` 为生成中断（也包括未能替换已有的完整报告），`filtered` 为上游过滤。

- `facts` 含 `code/name/kind/asOf/metrics/overview/tables/references`，财务数据还可含 `published/business`。日期格式为 `YYYY-MM-DD`。`metrics` 中缺值为 `null`。走势三项是近 5 日、近 20 日涨跌幅，以及最近 5 日均量较此前 5 日的变化；都是百分数（`1.23` 即 `1.23%`）。基本面三项是当期累计营业总收入同比（百分数）、归母净利润和扣非归母净利润（人民币万元）。
- `review.markdown` 是给读者的正文，可以是标题、段落、列表、加粗或普通文本。模型不必提供 JSON、计算式或引用编号。网关另从正文提取 `title` 和 `paragraphs` 供旧客户端使用。
- `review.reportId` 是网关生成的 32 位十六进制标识，成功替换报告后才更新。`review.analysisAt` 是本次任务取材时间，`review.generatedAt` 是模型返回可读结果的时间，`review.marketAt` 仅在走势纳入当日分时时提供，代表实际采用的最后一个行情点。三者都是带时区的 ISO 8601 时间；命中缓存不重写时间。
- 「查看依据」独立展示数据和材料。`review.references` 包含网关取得的来源；可选 `review.comparison` 为同篇报道所涉股票的同期行情对照，`review.tables` 为补充表格。表格包含 `title/columns/rows`；来源包含 `title/date/url/excerpt`。公告的 `date` 是落款日期；若有实际公开时间，另附 `publishedAt`，可能早于落款日。同一 URL 优先保留带节选的版本。
- 走势按 UTC+8 的 15:05 切换完整收盘日。保留最多 61 根前复权日线（60 个交易日加基准日），提供同区间沪深 300 涨跌、均量、均线及区间收盘路径。回吐/收复衡量的是收盘价差，不是涨跌幅。分析时按可用情况补充同期行业、同业个股、成交额、换手率、公司公告和近期报道。行业的自然月不等于固定交易日数。报道与同行表现不证明涨跌原因。
- 新分析另外读取当日交易时段内、不晚于取材时刻的分时数据。分时的昨收、开盘、最新价、样本高低点、路径和沪深 300 同分钟涨跌幅单列，不改写日线指标或数据版本。累计量与此前 3 至 4 个交易日截至相同分钟的累计量中位数比较，数据不足时省略。休市或仅有历史分时数据时不伪造最新价。
- 基本面取最多九期已披露的累计数据，推算最多八个单季，区分归母与扣非差额、盈利能力及现金流。银行另列净息差、资产质量、存贷款与收入构成。分析时可补充按披露期核验的分业务数据、经营回顾与公告节选、带独立交易日期的估值参照。不同口径的营收构成不能相加；归母不为正时不计算差额占归母的比例。
- 两类报告按取材时间筛选近期公告，按重要性和时效选取最多 4 份，合并同批定增配套文件，优先预案或进展公告，核对证券、公告编号、标题及日期后提取条款和项目表。若缺失募资用途，最多另查同批 1 份可行性报告，单列出处。公告及走势新闻不以最近完整交易日为截止，不用晚于分析时刻的报道。缺少原文时仅传标题，不假设条款。
- 补充材料只在手动发起新分析时请求；单个可选来源不可用时省略，不以零代替缺失。模型自行选择分析角度，可以直接给出推算结果。网关不逐句核对正文中的数字或判断，也不把正文中的网址当作来源，不返回思考过程。
- 首次生成被截断但已有可读正文时，返回 `state: "ready"` 和 `review.partial: true`。重新分析时 `pending` 可同时返回旧 `review`；失败或截断不替换已有完整报告，仍返回 `ready`、原报告及本次失败的 `reason`。没有旧报告的失败返回 `failed`。刷新或重开只读取已有内容，不会自动重试。
- `reanalyze` 需提供当前 `revision` 和 `review.reportId`。报告已被其他请求替换时直接返回新报告，版本不符或原报告已被淘汰则返回 409。旧版 `analyze` 仍能主动重试部分解读，但不会替换完整解读。
- 每次访问最多每 5 分钟复查行情一次，跨收盘边界重新读取。财务数据按已披露的最新定期报告，每 15 分钟或跨日复查。只在请求时更新。同一进程按证券和类型共享最近 512 份公开数据和成功解读；相同版本刷新及并发请求复用结果。网关重启、缓存淘汰、分析失败或中断、数据变化后，只有用户再次点击分析才可能重新计费。
- 非法参数 400，账号鉴权失败 401，过期或不匹配的版本 409（由用户重新刷新），有效数据不足 422，网关限流 429，核心数据上游不可用 502。DeepSeek 异常不影响行情和资讯接口。

### `GET /v1/news/feed`

必填 `section=headlines`（证券聚焦，栏目顺序）或 `section=wire`（股市直播和全球快讯，去重后按时间倒序）。返回样例：

```json
{
  "items": [
    {
      "id": "202601050000000001",
      "title": "示例公司发布公告",
      "summary": "",
      "source": "示例媒体",
      "publishedAt": "2026-01-05T09:30:00+08:00",
      "codes": ["SH600000"]
    }
  ],
  "checkedAt": "2026-01-05T01:31:00.000Z",
  "status": "ok",
  "more": ""
}
```

- `id` 是 18 位字符串，不能转为 JS 数字。`publishedAt` 为发布时间（UTC+8）；`checkedAt` 是参与合并的栏目中最早一次成功检查首页的时间（UTC），不是新闻发布时间。`summary`、`codes` 可以为空。
- `headlines` 的条目可带 `topics`，例如 `["companies","international"]`。值来自同一次请求中的东财栏目编号：`market` 大盘分析、`sectors` 板块聚焦、`companies` 公司资讯、`domestic` 国内经济、`international` 国际经济、`industry` 产经资讯。标签可重叠，不命中这些栏目时省略该字段。不要按单值枚举处理，也不要从「全部」中移除无标签的报道。
- `status` 为 `ok`、`partial`（部分栏目失败）或 `stale`（更新失败，保留旧数据）。没有可用数据返回 503。缓存时间、条数上限和限流策略见[资讯集成](docs/NEWS_SEARCH_INTEGRATION.md)。
- `more` 非空时可将其原样作为同一栏目的查询参数 `more` 获取更早的内容。响应是**完整列表**，应替换而非追加。翻页边界按网关进程共享，传入已失效的游标会返回当前列表。不要构造上游页码或时间戳。
- 搜索在客户端完成。接口不接收关键词或自选列表。

### `GET /v1/news/security`

提供东方财富证券详情页的关联报道，按发布时间倒序排列，不是从市场快讯筛选的结果。`newsFeed.security: true` 表示网关提供此接口。

- `code` 必填，单个 `SH` 或 `SZ` 加六位数字的证券代码，如 `/v1/news/security?code=SZ002428`。不接受代码列表、搜索词或其他筛选参数。
- 响应与 `/v1/news/feed` 相同。`codes` 仅包含所查询的代码，表示上游关联，不表示标题或正文一定出现该证券；`summary` 可为空。只保留新闻稿，不包含财富号帖子，不保证覆盖全部公告。
- 上游每页 20 条。传入上次返回的非空 `more` 获取更早内容，如 `/v1/news/security?code=SZ002428&more=2`。按证券独立缓存，返回累计去重结果，最多 200 条。不要把其他证券的游标传入本接口。
- 无报道时可正常返回 `items: []` 和 `more: ""`。上游失败且无可用缓存时返回 503。使用与市场列表相同的鉴权和正文接口。

### `GET /v1/news/article`

`id` 必须来自网关当前的市场或个股资讯列表，例如 `/v1/news/article?id=202601050000000001`。返回结构化内容，不包含原始 HTML。`source` 为空时沿用列表来源。

```json
{
  "source": "示例媒体",
  "blocks": [
    { "kind": "heading", "text": "进展" },
    { "kind": "paragraph", "text": "公司发布公告。", "emphasis": [[4, 6]] },
    { "kind": "image", "alt": "" }
  ]
}
```

`emphasis` 可选，标记原文加粗部分。每对偏移量按 UTF-16 代码单元计算，包含起点，不包含终点。快讯的 `summary` 不一定是全文，点击后应请求正文；篇幅短的消息也可能只有一个段落。正文不可用时可展示已有摘要，并提供重试和 `https://finance.eastmoney.com/a/{id}.html` 原文入口。

### `GET /v1/news/image`

`id` 指定已缓存正文，`index` 是图片在整个 `blocks` 数组中的下标，从 0 开始。例如上例传 `index=2`。网关只读取正文中允许的图片地址，不接受 URL 参数。返回 JSON：`mime` 为 `image/jpeg`、`image/png` 或 `image/webp`，`base64` 是不含前缀的 Base64 内容。

2 MiB 限制针对客户端接收的整个 JSON 响应，而非原图。能直接放下的图片保留原始字节，否则网关生成适合阅读和放大的 WebP，必要时等比缩小。客户端应按响应中的 `mime` 解码，不应根据原文链接推断格式。上游下载与转码的资源限制见[资讯集成](docs/NEWS_SEARCH_INTEGRATION.md)。

### `POST /v1/news/search`

旧客户端的兼容接口，由 Gateway 调用东方财富妙想，需配置 `MX_APIKEY`。请求示例：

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

也可以传入最长 300 个字符的完整 `query`。服务端负责检索词补全、扩展检索、严格时间过滤、默认/最新/最旧排序、类型过滤、去重和缓存。响应包含 `items`、`outOfRangeItems`、`stats` 和 `meta`。完整约定见 [`docs/NEWS_SEARCH_INTEGRATION.md`](docs/NEWS_SEARCH_INTEGRATION.md)。

### `POST /v1/quotes`

批量报价默认使用腾讯，可指定 `source`。代码数组上限由 `BONGOSTOCK_MAX_CODES` 配置，默认 300 个，校验长度后去重。请求示例：

```json
{ "codes": ["SH000001", "SZ399001"] }
```

返回 `quotes` 数组，条目字段与 `/v1/stock` 一致。

### `POST /v1/search`

请求：`{ "query": "588170" }`。响应：`{ "candidates": [{ "code": "SH588170", "name": "..." }] }`。

### `POST /v1/trends`

请求：`{ "code": "SH000001", "days": 1 }`，`days` 可为 `1` 或 `5`。响应的 `data` 对象包含 `code`、`name`、`preClose`、`points`、`source` 和 `volumeMode: "minute"`。

`preClose` 是最新交易日的前收盘价。客户端绘制多日分时时，使用日 K 中严格早于首个展示日期的最后一个收盘价作为中线，而不是将最后一天的昨收当成整个区间的基准。

沪深分时按交易时间（UTC+8）升序返回，每日 09:30–11:30、13:01–15:00，最多 241 个点。09:30 为开盘成交，13:01 为午后第一分钟。两种来源的 `volume` 均为该分钟成交量（手），`amount` 为该分钟成交额（元），不是当日累计值。无法确定的值为 `null`，零成交为 `0`。无需再次差分。

腾讯分时的最后一个交易点还可携带 `sessionTotals`，其中 `volume`（手）和 `amount`（元）是该交易日截至该点的原始累计值。修正或缺点可能使单分钟值无法确定，但累计值仍有效。两者不能相加，也不能把累计值当成单分钟数据。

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

响应的 `klines` 数组提供 `date`、`open`、`close`、`high`、`low` 和可用时的 `volume`、`source`、`adjust`。`period` 支持 `day`（默认）、`week`、`month`，`count` 为 1～120（默认 30），`adjust` 为 `none`（默认）、`qfq`、`hfq`。客户端详情请求 30 根前复权日 K。指数直接使用腾讯 K 线；腾讯沪深前复权日 K 请求失败或为空时，网关还会尝试腾讯的 `fqkline` 接口。

请求腾讯前复权日 K 时，优先返回前复权序列。若腾讯仅返回不复权日线，且同一响应中的证券代码和 ETF 类型均已核实，则整段使用不复权日线，每条标记 `"adjust": "none"`。普通股票不使用此回退。

## stock-api 风格扩展

### `POST /v1/stock`

对应 `stocks.<source>.getStock`：

```json
{ "code": "SH600519", "source": "auto" }
```

响应的 `stock` 对象包含 `code`、`name`、`percent`、`now`、`low`、`high`、`yesterday`，以及可用时的 `source`。

### `POST /v1/stocks`

对应 `stocks.<source>.getStocks`：

```json
{ "codes": ["SH600519", "SZ000651"], "source": "tencent" }
```

返回 `stocks` 数组，条目字段与 `/v1/stock` 一致。

### `POST /v1/inspect`

对应 `stocks.<source>.inspectStock`：

```json
{ "code": "SH600519", "source": "auto" }
```

`source=auto` 会返回自动兜底过程及各数据源状态；指定单一数据源时只检查该源。

### `source`

报价、搜索、K 线和诊断的 `source` 默认为 `tencent`；分时走独立的数据源选择逻辑。可选值：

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
| `weeklyNumber` | 仅 `source=weekly`：指定每周必看期号，十进制安全正整数（1～9007199254740991）；省略时取最新一期。空值、重复、前导零、小数或用于其他来源均返回 `400` |
| `refresh` | `1` 表示跳过缓存并重新请求；每周必看只清除当前账号、当前期号选择的集合与分页缓存，省略期号时重新查询最新一期 |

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

`cover` 指向本网关，客户端拼接保留挂载前缀的网关地址并使用媒体鉴权，不需要知道上游域名。V2EX 条目没有 `cover` / `bvid` / `cid`，且 `hasMore` 恒为 `false`（该接口一次固定给 10 条，没有翻页概念）。

列表缓存 10 分钟，可用 `BONGOSTOCK_FEED_CACHE_MS` 调整，按登录凭据隔离。每周必看的指定期号、默认最新一期使用独立缓存；同一期的不同分页共用完整集合，刷新会清除该选择下的全部分页，不影响其他期或其他账号。并发分页共用在途集合请求，刷新前的迟到结果不能覆盖刷新后的缓存。其他来源刷新清除该来源的分页缓存。

关注的响应可能包含 `nextCursor`；下一次请求同时传 `page=2&cursor=<nextCursor>`，之后依次递增 `page` 并更新游标。每周必看和排行对完整集合分页。每周必看响应提供可选字段 `weeklyNumber`（正整数），表示当前返回视频集合的实际期号；分页和缓存响应保留该集合的期号，重新获取新一期视频后随新集合更新。其他来源不提供此字段，旧版网关也可能缺省，客户端不应自行推算期号。`rank` 上游失败时回退热门，返回 `fallbackSource: "bili"` 和 `notice`；客户端应展示该提示，不能把回退内容当成真实排行榜。`cid` 可缺省，播放时由网关查询。

### `GET /v1/feeds/weekly/issues`

返回上游实际提供的每周必看期数，不推算或补齐期号；按期号降序排列、去重。仅接受 Bearer 鉴权，不接受媒体 query token 或自选管理 Cookie。

```json
{
  "issues": [
    { "number": 400, "name": "2026第47期 11.20 - 11.26" },
    { "number": 399, "name": "2026第46期 11.13 - 11.19" }
  ]
}
```

`number` 为安全正整数；`name` 保留上游名称及其日期、合并空白并限制为 120 字符，名称缺省时为「第 N 期」。上游列表最多接受 2000 项，格式错误或非法期号返回 `502`；合法空列表返回 `{ "issues": [] }`，此时不指定期号的视频请求返回 `502`，不会伪造最新一期。

目录是公开元数据，上游请求不携带账号 Cookie，缓存 12 小时。可传 `refresh=1` 强制更新目录（`refresh=0` 或省略使用缓存）；未知或重复参数、非法 `refresh` 返回 `400`。刷新目录不替换已缓存的视频集合。目录与视频请求仍使用网关现有超时、限流和上游错误处理，未配置期数服务返回 `501`。

选择期数后请求 `/v1/feeds?source=weekly&weeklyNumber=399&page=1&size=20`，后续分页带相同 `weeklyNumber`；选中期刷新继续带该期号并加 `refresh=1`。指定期数直接请求该期视频，无需先请求目录，不会在该期不可用时偷偷回退最新一期。视频响应的 `weeklyNumber` 绑定本次集合，上游若提供不同的 `config.number` 则返回 `502`。不指定期数的旧客户端保留默认最新一期行为；最新一期集合仍有效时，不因其他账号或目录刷新而改标期号。

### B 站账号

| 接口 | 响应 |
| --- | --- |
| `GET /v1/bili/qrcode` | `{ "key": "...", "url": "https://..." }`；客户端根据 `url` 本地生成二维码 |
| `GET /v1/bili/qrcode/poll?key=...` | `{ "status": "waiting\|scanned\|success\|expired" }`，可带 `message` |
| `GET /v1/bili/status` | `{ "logged": false }` 或 `{ "logged": true, "nickname": "...", "mid": "123", "revision": "..." }`；`nickname` 可省略 |
| `DELETE /v1/bili/session` | `{ "ok": true }`；清除当前 token 对应的 B 站凭据，不代表注销 B 站其他会话 |

上述账号接口仅允许 Bearer 鉴权。轮询建议每 2.5 秒一次，前次完成后再安排下次；成功、过期、错误或关闭弹窗后停止。登录成功时服务端保存 Cookie，客户端不接收 Cookie。主用户的会话文件由 `BONGOSTOCK_BILI_SESSION_FILE` 指定，默认 `/var/lib/bongostock-gateway/bili-session.json`，权限 `600`。同一网关中，使用相同 token 的设备共用该用户的 B 站会话。其他用户单独登录。

未登录或登录失效的关注请求返回 `409` 并提示重新扫码。上游网络错误返回 `502`，不会被伪装成退出登录。

`mid` 是经 B 站 nav 接口验证的正整数十进制字符串，不从 Cookie 中推断。`revision` 是服务端随机生成的不透明会话代际，不包含凭据；同账号重新登录、退出、检测到凭据文件内容变更、进程重启都会使旧代际失效。客户端不得解析或持久依赖其格式。缺少 `mid` 或 `revision` 时，客户端不能读取账号历史、收藏与稍后再看，也不能上报账号进度。生成新二维码或退出后，旧二维码及迟到的轮询结果不能写入登录凭据；重启后也需要重新生成二维码。

### `GET /v1/bili/watch-later?mid=123&revision=...&page=1`

读取当前账号的稍后再看视频，按添加时间倒序。使用 Bearer Token，并携带 `/v1/bili/status` 的 `mid` 和 `revision`。`page` 取 1～999999 的十进制整数（无前导零），默认 1；不接受重复或未知参数。上游每页 20 条。响应包含 `mid`、`revision`、`page`、`items` 和 `hasMore`。列表会跳过失效视频、分隔符和同页重复项；即使返回不足 20 条，也应按 `hasMore` 判断是否还有下一页。

每项包含 `id`（`watchLater:BV…`）、`source`（`watchLater`）、`aid`（十进制字符串）、`bvid`、`title`、`url`、`cover` 和 `progressSec`（秒，-1 表示已看完），以及可选的 `author`、`cid`、`durationSec`。仅在分 P 一致时使用该进度续播。

### `POST /v1/bili/watch-later`

仅接受 Bearer Token，JSON 正文上限 4 KiB，且只接受示例中的四个字段。添加单个视频传 `{"mid":"123","revision":"rev","action":"add","bvid":"BV1xx411c7mD"}`；移除单个视频传 `{"mid":"123","revision":"rev","action":"remove","aid":"2024"}`。成功返回 `{"mid":"123","revision":"rev","ok":true}`。网关代为提交登录凭据，不接收客户端 Cookie 或 CSRF 字段。不提供批量清空或自动删除。

读写均校验当前登录身份，失效返回 403，登录会话变化返回 409，列表已满返回 422。列表不在网关持久化。写入超时或会话变化时先刷新列表确认结果，不自动重发操作。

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

`progress=-1` 按社区接口惯例映射为 `completed=true, positionSec=0`；该标记的真实账号行为仍需只读验证。`durationSec` 是上游视频总时长，仅供列表展示，不能用于分 P 续播校验，也不据此推断完成状态。`cover` 永远是本网关的相对路径，不返回外部封面地址。客户端按账号和分 P 匹配续播位置。读取失败时可保留本次会话已加载的云端记录；不能把未上报成功的进度当作已同步。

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

### `GET /v1/bili/favorites/folders?mid=123&revision=...`

只读列出当前登录账号**自己创建**的收藏夹，包括当前 Cookie 可读的私密夹，不包含订阅他人的收藏夹。必须携带最近一次 `/v1/bili/status` 的 `mid` / `revision`，仅接受 Bearer，不接受媒体 query token 或自选管理 Cookie；成功与错误响应均为 `Cache-Control: no-store`。

```json
{
  "mid": "123",
  "revision": "opaque-session-generation",
  "folders": [{ "id": "987123", "title": "收藏夹", "mediaCount": 20, "isPrivate": true }]
}
```

仅允许 `mid`、`revision` 两个查询参数，未知、重复或缺失参数返回 `400`。`id` 是完整收藏夹 ID（上游 `id`，不是 `fid`），始终以字符串返回；`mediaCount` 是上游资源总数，包含可能无法展示的失效资源或非视频，不等于可播放视频数。

### `GET /v1/bili/favorites/videos?mid=123&revision=...&folderId=987123&page=1`

只读获取指定收藏夹中的普通视频。仅允许 `mid`、`revision`、`folderId`、`page`；前三者必填，`page` 默认 `1`。`folderId` 为最多 20 位、无前导零的正整数十进制字符串，`page` 为 `1`～`50` 的十进制整数，不接受空值、小数、指数写法、未知或重复参数。鉴权、身份绑定及缓存策略与收藏夹接口相同。

```json
{
  "mid": "123",
  "revision": "opaque-session-generation",
  "folderId": "987123",
  "page": 1,
  "items": [{
    "id": "favorites:BV1xx411c7mD",
    "source": "favorites",
    "bvid": "BV1xx411c7mD",
    "title": "收藏视频",
    "url": "https://www.bilibili.com/video/BV1xx411c7mD",
    "author": "作者",
    "stat": "1.2万播放",
    "durationSec": 200,
    "cover": "/v1/media/cover?bvid=BV1xx411c7mD"
  }],
  "hasMore": true
}
```

- 每次资源查询（包括后续页）都先用同一份身份快照重新读取当前账号的收藏夹列表并校验归属；不允许指定其他账号的收藏夹，也不缓存账号收藏列表。资源响应的收藏夹 ID 和创建者还会再次校验。
- 仅返回上游 `type=2`、有效 `bvid` / `bv_id` 的普通视频。过滤 `attr=9/1` 的失效资源、非视频、无效条目和页内重复视频，发生过滤时返回 `notice`，客户端应展示。`id` 固定为 `favorites:<bvid>`，同一视频跨收藏夹保持稳定。
- `author` / `stat` / `durationSec` 无有效数据时省略。`cid` 只有上游提供有效值时才返回，不为列表逐条补查；播放时使用现有媒体接口解析。封面只返回网关相对路径，上游封面交给 `mediaProvider.rememberCover`，不会把上游封面 URL 返回给客户端。
- 上游固定每页 `20` 条资源，按收藏时间排序。`hasMore` 依据上游 `has_more`，不以过滤后的数量判断结束；`items=[]` 且 `hasMore=true` 时仍可继续翻页。第 `50` 页若上游仍有更多，返回 `hasMore=false`，同时 `notice` 明确说明“仅加载前 1000 条收藏资源，尚有更多内容”，不能据此显示“全部已加载”。
- `data.list=null` 仅在收藏夹 `count=0` 时按空列表处理；`data.medias=null` 仅在资源响应的 `info.media_count=0` 且 `has_more=false` 时按空夹处理。其他缺失、隐藏或畸形数据返回 `502`，不冒充空收藏。
- 上游路径为 `/x/v3/fav/folder/created/list-all?up_mid=<verified-mid>&type=2` 和 `/x/v3/fav/resource/list?media_id=<folder-id>&pn=<page>&ps=20&order=mtime&type=0`。两步使用 `auth.capture(mid, revision)` 捕获的同一 Cookie；成功与失败都检查会话代际，换号后的迟到响应返回 `409`。每次上游请求（含 JSON 读取）均有限时。

错误体为 `{ "error": "..." }`：`400` 参数无效；`401` 网关 Bearer 缺失/错误；`403` B 站未登录、登录失效，或指定收藏夹不属于当前账号/已不可用；`409` 身份或代际不匹配、请求期间会话变化；`501` 收藏服务未注入；`502` 上游网络、超时、HTTP、JSON、畸形数据或其他业务错误。上游 HTTP 401 仍视为 `502`，不与网关鉴权混淆。响应不回传 Cookie 或上游原始错误消息。

此功能不创建、删除收藏夹，也不添加、取消收藏。接口依据社区记录的网页 API（[收藏夹信息](https://github.com/bilibili-plugins/bilibili-api-collect/blob/master/docs/fav/info.md)、[收藏内容列表](https://github.com/bilibili-plugins/bilibili-api-collect/blob/master/docs/fav/list.md)），不是官方稳定开放接口；本地 mock 测试不代表真实账号收藏、私密夹或播放已验收。

### `GET /v1/bili/info?bvid=BV1rg1FzvEiP`

播放器打开「视频信息」时按需查询。使用网关 Bearer 鉴权，不接受查询参数中的 token。只需传入 `bvid`（`BV` 后接 10 位英文字母或数字），无需提供 B 站账号 ID 或会话版本。响应示例：

```json
{
  "bvid": "BV1rg1FzvEiP",
  "title": "视频完整标题",
  "author": "示例作者",
  "publishedAt": "2023-11-14T22:13:20.000Z",
  "description": "第一行\n第二行"
}
```

`author` 和 `publishedAt` 在上游未提供有效值时省略。发布时间以 UTC 表示。简介保留内部换行；缺失或只有 `-` 时返回空字符串。视频编号无效返回 400，未配置详情服务返回 501，上游返回的编号不符或标题为空时返回 502。详情与播放流独立请求，读取失败不要求重启播放。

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

普通分组上限 50 个，名称最长 20 个字符，跨组去重后最多 300 只证券。星标由盯盘服务管理，客户端将其展示为虚拟分组，不计入 `groups`。

每个用户有独立的自选数据与备份。主用户的数据保存在 `BONGOSTOCK_WATCHLIST_FILE` 指定的 JSON 文件（默认 `/var/lib/bongostock-gateway/watchlist.json`，权限 600）。结构仿照桌面客户端：`{ version, updatedAt, groups: [{ id, name, codes[] }], names: { code: 名称 } }`。`updatedAt` 为最近一次写入的服务器时间戳（毫秒，严格单调递增）；`names` 由服务端在添加股票时通过上游行情源自动解析，客户端无需自己维护名称。

### 备份与回滚

每次写入（增删分组/股票、replace 同步、restore 回滚）成功后，服务端都会把**新状态**存为一份快照，最多保留最近 10 份，写入伴生文件 `watchlist.backup.json`（与主文件同目录）：

- 快照记录的是**每次写入完成后的完整状态**（`groups + names + updatedAt`），新的在前；
- `restore` 把当前状态整体恢复到某个快照；
- 回滚本身也是一次写入，会生成新快照并推进 `updatedAt`——客户端凭 `since` 增量检查会自动拉到回滚后的数据，无需额外通知；
- 快照写入失败只记日志，不影响主数据（主文件永远是权威）。

自选快照不含星标、到价规则、异动记录和 B 站会话。恢复时会按新列表核对星标；被移出全部分组的证券会停止跟踪。请通过以下接口查看和恢复快照，不要在运行时编辑数据文件。

### `GET /v1/watchlist/backups`

列出全部历史快照（最多 10 份，新的在前）：

```json
{
  "snapshots": [
    {
      "savedAt": 1755648000000,
      "updatedAt": 1755647990000,
      "groups": [{ "id": "ab12cd34", "name": "自选股", "codes": ["SH600036"] }],
      "names": { "SH600036": "招商银行" }
    }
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

### `POST /v1/watchlist/replace-all`

用请求中的 `groups` 整表覆盖当前自选数据（供客户端全量同步）。服务端会重新校验分组与代码、清理失效的名称映射，并尝试解析新代码的证券名称。请求示例：

```json
{
  "baseUpdatedAt": 1755648000000,
  "groups": [{ "id": "ab12cd34", "name": "自选股", "codes": ["SH600036"] }]
}
```

成功后返回更新后的完整自选状态。正式网关的 `baseUpdatedAt` 字段可选，客户端同步时应始终提供，共享账号预览网关要求此字段。该字段用于检测写入冲突：携带客户端上次同步的 `updatedAt`，若云端在此期间已被其他终端修改，返回 `409` 与最新状态，调用方应重新拉取后再合并，避免静默覆盖更新的云端数据。

兼容接口 `POST /v1/watchlist/replace` 也接收完整分组。云端超过 8 组时，如果这个接口收到 8 组或更少，服务端返回 `422` 并保留当前数据，以免旧客户端覆盖它无法显示的分组。需要明确减少分组数量时可使用 `replace-all` 或逐组删除。向旧网关同步超过 8 组时，如果 `replace-all` 返回 `404`，请升级网关。

### `POST /v1/watchlist/groups`

新建分组：`{ "name": "自选股" }`。每位用户最多 50 个分组，分组名最长 20 字符、不可重名。新增、整表同步或恢复备份超过此上限时返回 `422`（`code: watchlist_group_limit`）。已有超过 50 个分组的数据可以完整读取、排序和减少数量。新增分组或证券后，如果整表同步请求超过 64 KiB，返回 `413` 并保留原数据。响应为更新后的完整状态。

### `DELETE /v1/watchlist/groups/{id}`

删除分组（至少保留一个分组）。响应为更新后的完整状态。

### `POST /v1/watchlist/groups/{id}/codes`

向分组添加证券：`{ "code": "600036" }`。支持 6 位纯数字（自动按沪深规则补齐 `SH`/`SZ`）或带前缀的 `SH600036`/`SZ000858`。同一证券可加入多个分组，但全部组合计最多 300 只不同证券。服务端解析并保存证券名称。响应为更新后的完整状态。

### `DELETE /v1/watchlist/groups/{id}/codes/{code}`

从分组移除证券。响应为更新后的完整状态。

### 星标盯盘

`GET /v1/watchlist/monitor` 返回当前账号的 `stars`、`settings`、`events` 和摘要。请求需要 Bearer token 或自选管理会话，浏览器会话写操作还要带当前页面的 `X-BongoStock-Account`。

- 摘要包含最新事件序号 `seq`、已读位置 `read`、星标数 `count`、仅记录开关 `quiet` 和最新事件时间 `latest`（Unix 毫秒，暂无为 0）。`?brief=1` 只返回摘要，不含证券和价格。
- `signal` 为最近一条非静默事件的 `{id, at}`，无此事件时为 `null`。静默记录仍推进 `seq` 和 `latest`。客户端判断新提醒时比较 `signal.id` 与上次轮询的 `seq`、当前 `read`，按 `signal.at` 判断时效，并遵守 `quiet`。同一批里后到的静默记录不会覆盖之前的提醒。
- `?since=<seq>` 与当前序号相同时省略 `events`，仍会返回星标、目标价与设置。客户端按 `oldestDay`（UTC+8 日期）清除已过期的缓存。事件按账号递增编号，展示时按行情时间 `at` 降序。每条含 `id, code, name, at, price, percent, direction` 及本次命中的 `rapid, reversal, daily, targets` 等字段；涨跌幅以百分数表示。
- 盯盘仅按价格判断和记录异动，不依赖历史成交量。分时图的成交量、成交额由客户端根据分时行情计算。
- `GET /v1/watchlist` 完整结果中有星标时附加 `stars`（代码数组）。自选的 `updatedAt` 只表示自选列表变更，不能用于检测盯盘更新。

`POST /v1/watchlist/monitor` 用以下请求体更新状态，成功后返回与 GET 相同的快照：

| 操作 | JSON 示例 |
| --- | --- |
| 加星或取消 | `{"action":"star","code":"SH600703","value":true}` |
| 到价一次（突破为 1，跌破为 -1） | `{"action":"target","code":"SH600703","price":20.5,"direction":1}` |
| 取消到价提醒 | `{"action":"cancel","code":"SH600703","id":"返回的目标价规则 id"}` |
| 调整灵敏度 | `{"action":"settings","key":"sensitivity","value":"normal"}` |
| 开关快速涨跌、反转、日涨跌幅或仅记录 | `{"action":"settings","key":"quiet","value":true}` |
| 标记已读 | `{"action":"read","through":7}` |

只有自选中的沪深证券可加星。同一证券跨组只监控一份。取消星标或从最后一个分组删除证券会移除其规则，历史记录不受影响。每只最多 10 条目标价，最多三位小数。已有报价时，突破目标必须高于最新价，跌破目标必须低于最新价。同方向同价位不可重复添加。价格从目标一侧到达或越过目标时触发，触发记录与规则删除一起写入磁盘。已读位置不能回退或超过最新序号。

#### 触发规则

`rapid`（快速涨跌）和 `reversal`（冲高回落、触底反弹）默认开启。`daily`（当日涨跌幅）及 `quiet`（仅记录）默认关闭。`quiet` 只影响客户端提示，不停止采样或写入。同一笔行情命中多个条件时合并为一条记录。

| `sensitivity` | 1 分钟快速涨跌 | 5 分钟快速涨跌 | 从阶段高点回落或低点反弹 |
| --- | --- | --- | --- |
| `low` | 1.2% | 2.25% | 3% |
| `normal`（默认） | 0.8% | 1.5% | 2% |
| `high` | 0.5% | 1% | 1.3% |

- **快速涨跌**：比较当前价与相应窗口内本段最早的有效价格。两个窗口同时达标时取 1 分钟。同方向达标后不滚动重复报告；两个窗口的幅度均低于各自阈值的 55% 后解除限制。出现达标的反向波动可直接切换方向。
- **反转**：先确认上行或下行，再从已记录的高点或低点判断反向幅度。触发后切换方向，重新记录极值。单向上涨本身不算反弹。
- **当日涨跌幅**：以昨收为基准，涨跌两个方向分别每 3% 一档。只记录当日该方向新到达的更远档位；一次跨多档只记最远一档。
- **到价**：突破要求前价严格低于目标且现价大于等于目标；跌破反之。没有上一笔报价时使用昨收作为前价。只处理规则创建时刻及以后的行情。一次越过多个目标时，一并记录并移除已触发的规则。

#### 同向异动与剧烈震荡

每条普通异动保留独立的 `id`，附带 `episode: {kind, start}`（`start` 是本段首条异动的行情时间，Unix 毫秒）。同一证券按行情时间倒序展示时，以本段最新事件的 `start` 为界收拢此前的普通异动。历史记录不回写。到价和日涨跌幅新档位始终单独记录，不计入换向次数，也不延长静默。

- `move`：从首次命中起 60 秒内的连续同向异动合并，后续命中标记 `silent: true`，不顺延这一分钟。
- `range`：最近 5 分钟内普通异动两次换向时确认震荡，起点追溯到窗口内最早异动所在段。确认时提醒一次，后续普通异动只记录。连续 5 分钟没有普通异动则结束。
- 确认时固定从该段起点到确认时的最高、最低采样价。向外突破相应边界的幅度达到当前灵敏度的 1 分钟阈值时结束震荡。若启用快速涨跌，触发一条带 `breakout: {from, percent}` 的非静默记录，分别表示被突破的边界价和相对它的有符号百分比。同一次采样的其他命中仍合在该条记录中。

#### 采样与保留

网关按 UTC+8 工作日 09:30～11:33、13:00～15:03 约每 10 秒批量拉取星标报价。收盘后多轮询几分钟是为接收延迟行情，只接受交易时段内的行情时间。遇到缺口会尝试用当日分时收盘价补齐。盘中加星时，历史价格可用来确定当日高低点与已到过的档位，快速涨跌从加星后的首笔有效行情重新计算。重复或倒序的时间戳不参与判断；午休、隔夜或超过 90 秒的采样间隔会重置快速涨跌窗口和异动分段。采样间的短暂触价可能漏报。

正式网关按账号在自选文件路径后追加 `.monitor.json` 存储状态。记录保留最近 5 个有采样的交易日、最多 3000 条，与客户端 5 日图能否覆盖该日期无关。[共享账号预览](docs/SERVER_DEPLOYMENT.md#共享账号预览)只同步星标证券及顺序，`target`、`cancel`、`settings`、`read` 均作用于当前环境。预览端取消星标时，若正式版仍有该证券的到价提醒则返回 `409`，由用户在正式版处理。

### 自选管理页面

`GET /watchlist`（无鉴权）返回一个静态 HTML 管理页，用于增删查自选分组与股票。

两种进入方式：

**① 从客户端一键打开（推荐）**

客户端用系统浏览器打开 `GET /watchlist?t=<token>`，服务端校验通过后下发会话 cookie 并 302 到 `/watchlist?account=<用户 ID>`：

```http
HTTP/1.1 302 Found
Set-Cookie: bs_session=<sha256 派生值>; HttpOnly; SameSite=Lax; Path=/; Secure; Max-Age=2592000
Location: /watchlist?account=<用户 ID>
```

token 只在这一次请求的地址里出现，跳转后地址栏只保留用户 ID。cookie 有效期 30 天，期间打开免输入。`Secure` 仅在 `X-Forwarded-Proto: https` 时添加。

**② 手动输入**

直接访问 `/watchlist`，在页面里填入与客户端相同的 Bearer Token。token 存在浏览器 localStorage 里。

管理页的 cookie 仅允许访问 `/v1/watchlist` 与其子路由。页面在 cookie 请求中携带 `X-BongoStock-Account` 指明打开页面时的用户 ID。使用 cookie 写入时必须带此头，身份不一致时返回 `401`。浏览器切换账户后，旧标签页无法写入新账户。证券搜索使用 `POST /v1/watchlist/search`，请求和响应字段与 `/v1/search` 相同。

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
| 403 | 账号历史、进度、稍后再看或收藏接口的 B 站登录或 CSRF 凭据失效；收藏夹不属于当前账号或已不可用 |
| 404 | 路径、自选分组或 restore 快照不存在，或资讯编号、正文图片不在当前缓存中 |
| 405 | HTTP 方法不支持 |
| 409 | 自选同步冲突、未同步自选、未加星或重复目标价；关注接口未登录；B 站身份/会话代际或二维码已变化 |
| 413 | 请求正文超过上限（进度和稍后再看写入各 4 KiB，其余默认 64 KiB） |
| 422 | 分组超限、兼容写入可能丢失分组、目标价方向不符或数量超限、稍后再看列表已满 |
| 429 | 账号和来源 IP 的请求数超过限额，资讯翻页或内容请求过快，或旧版妙想限流、额度耗尽 |
| 501 | 旧版妙想检索、自选、盯盘、信息流、媒体或 B 站账号服务未配置或未启用 |
| 502 | 上游行情、资讯或视频服务不可用或返回无效数据 |
| 503 | 新版资讯列表无可用数据、正文不可用或图片不受支持 |
| 504 | 资讯上游请求超时 |
