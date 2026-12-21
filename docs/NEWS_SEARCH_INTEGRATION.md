# 资讯：栏目、正文与检索

## 要闻、快讯和个股资讯

市场资讯使用东方财富的三个公开栏目。个股资讯单独读取当前证券的关联报道。无需 `MX_APIKEY`，不调用大模型或第三方搜索。列表、正文、配图仍须通过网关鉴权。接口格式见 [HTTP API](../API.md)，验证命令见[部署指南](SERVER_DEPLOYMENT.md#6-安装并启动-systemd-服务)。

| 页面 | 数据 | 更新方式 |
| --- | --- | --- |
| 要闻 | [证券聚焦](https://finance.eastmoney.com/a/czqyw.html)，保留栏目顺序 | 首次 20 条，按需向前翻页，最多 120 条。首页缓存 10 分钟。 |
| 快讯 | [股市直播](https://kuaixun.eastmoney.com/zhibo.html)和[全球快讯](https://kuaixun.eastmoney.com/7_24.html)，按时间倒序合并 | 首次每个栏目 50 条，每个栏目最多 200 条。首页缓存 2 分钟。 |
| 个股资讯 | 东方财富证券详情页按沪深证券代码关联的报道，按发布时间倒序 | 用户打开时请求。每页 20 条，每只证券最多 200 条。首页缓存 2 分钟，最多缓存 64 只证券。 |
| 搜索 | 客户端匹配已加载的要闻、快讯的标题、摘要、证券代码 | 加载更早的资讯可扩大范围。不是全网或历史全文搜索。 |

个股资讯使用 `getListInfo`，将 `SH`、`SZ` 分别映射为 `1.`、`0.` 加六位数字，使用 `pageIndex` 翻页。请求 `cfh=0`，仅接受 `Np_dst=CMS` 且编号、标题、时间有效的报道。关联由东方财富提供，可能包含行业综述和多公司报道，并非完整公告列表。网关不会遍历自选或请求列表中提供的任意网址。

「证券聚焦」的 `columns` 可同时包含多个东财栏目编号。网关选取[大盘分析](https://stock.eastmoney.com/a/cdpfx.html)（407）、[板块聚焦](https://stock.eastmoney.com/a/cbkjj.html)（408）、[公司资讯](https://finance.eastmoney.com/a/cgsxw.html)（354）、[国内经济](https://finance.eastmoney.com/a/cgnjj.html)（350）、[国际经济](https://finance.eastmoney.com/a/cgjjj.html)（351）和[产经资讯](https://finance.eastmoney.com/a/ccjxw.html)（355）作为筛选标签。一次拉取即可完成映射，不再请求这六个栏目。无对应标签时保留在全部要闻中，不按标题猜分类。

网关在进程内共享公开栏目缓存，合并同一栏目并发请求。以文章编号或同日规范化标题去重，补齐较长的摘要和关联代码。客户端还可折叠同一只股票在 10 分钟内的重复开盘涨跌停或同幅度涨跌报道，保留每篇原文；不同幅度、方向和多股消息不合并。用户的自选分组、搜索词、已读状态不进入公共缓存。资讯不会触发盯盘事件。

正文只在点开后加载，返回纯文本段落、小标题、加粗位置及配图占位。图片接近阅读位置时再取。仅接受已缓存文章中的指定图片，不接受外部传入的 URL。正文、图片分别缓存 15 分钟，最多保留 64 篇和 8 张。`BONGOSTOCK_NEWS_TIMEOUT_MS` 同样约束新接口的单次上游请求，上限 6 秒。

网关按 Base64 编码和 JSON 包装后的大小判断配图能否直接返回。超过客户端 2 MiB 响应预算时，才用 sharp 将原图转成 WebP。常规图表优先保留分辨率，过大的长图按比例缩放；仍超出预算时，根据实际编码字节数重新从原图缩放。缓存只保存可返回的结果，不另存大图。为控制网关内存，单张原图下载最多 16 MiB，转码器最多解码 3200 万像素、输出 800 万像素。超出下载或解码能力、格式不支持时，只有该配图不可用，正文和原文链接不受影响。

上游为公开网页及其数据接口，可能调整结构、限流或暂停访问。网关没有后台轮询任务。翻页成功后同一栏目或同一只证券的下次翻页至少间隔 3 秒；未命中的个股列表、正文和图片请求分别至少间隔 500、600 和 500 毫秒。连续点开时，每类最多允许一个新请求等待下一个时段；同一资源合并请求，超出的不同资源返回 429。失败后至少等待 1 分钟再向上游重试。遇到上游 HTTP 429 暂停该站点至少 5 分钟，HTTP 403 或访问验证页至少 1 小时，并尊重更长的 `Retry-After`。两个快讯栏目共用站点，要闻和个股资讯也共用站点，同站点的栏目可能同时受影响。

列表部分受影响时返回 `partial`，只剩缓存时返回 `stale`。超过 24 小时未成功更新的栏目不再返回；没有可用栏目时返回 503。正文暂不可用时，客户端保留已有摘要及原文入口。实现与测试见[栏目与缓存](../src/providers/eastmoneyNews.ts)、[正文解析](../src/providers/eastmoneyArticle.ts)、[模拟上游测试](../test/eastmoneyNews.test.ts)。

## 旧版妙想检索

以下配置、查询参数和错误码仅针对 `POST /v1/news/search`。网关根据旧客户端的请求生成检索词，访问东方财富妙想 `news-search`，再过滤、排序并返回结果。

### 启用与验证

在网关进程环境中配置下表变量。使用仓库的 systemd 模板时，修改 `/etc/bongostock-gateway.env` 后重启对应服务。客户端不需要、也不应持有上游密钥。

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| `MX_APIKEY` | 空 | 为空时仅停用旧版妙想检索。 |
| `BONGOSTOCK_NEWS_TIMEOUT_MS` | 15000 | 单次上游请求超时，范围 2000～60000 毫秒。 |
| `BONGOSTOCK_NEWS_CACHE_MS` | 300000 | 检索结果缓存时间，范围 10000～3600000 毫秒。 |

1. 用自己的网关 token 访问 `GET /v1/capabilities`。`news.enabled=true` 表示网关配置了妙想检索，不代表上游密钥有效或仍有额度。
2. 带 `Authorization: Bearer <token>` 和 `Content-Type: application/json` 请求 `POST /v1/news/search`。最小验证可用 `{"scope":"market","depth":"compact"}`。完整命令见[部署指南](SERVER_DEPLOYMENT.md#6-安装并启动-systemd-服务)。
3. 检查 `meta.provider`、`meta.cached`、`stats` 和 `items`。验证真实上游时，缓存命中不能证明密钥仍有效。不要将网关 token、上游密钥或包含凭据的请求头写入日志。

### 查询条件

| `scope` | 默认 `preset` | 支持的预设 |
| --- | --- | --- |
| `market`（默认） | `overview` | `overview`、`macro`、`market`、`industry`、`company`、`announcement`、`report` |
| `briefing` | `auto` | `auto`、`morning`、`noon`、`evening`、`weekend` |
| `security` | `latest` | `latest`、`announcement`、`report`、`earnings`、`risk`、`industry` |

自动简报按 UTC+8 选择：周六、周日用周末简报；周一至周五在 12:00 前用早报、12:00 至 15:00 前用午报、15:00 起用晚报。这个选择不判断交易所休市日。

个股查询示例：

```json
{
  "scope": "security",
  "security": { "code": "SZ000858", "name": "五粮液" },
  "preset": "announcement",
  "timeRange": "3d",
  "sort": "newest",
  "types": ["announcement", "news"],
  "depth": "standard"
}
```

- `security` 范围必须提供 `security.code` 和 `security.name`，最长分别为 24 和 40 个字符。预设名最长 32 个字符。预设决定检索方向，`types` 才是结果类型过滤条件。
- `query` 为完整检索词，最长 300 个字符。有内容时替代预设生成的主检索词，不自动拼入证券名。个股范围仍需提交证券信息。
- `timeRange` 可选 `1d`（默认）、`3d`、`7d`、`all`。按检索时刻向前滚动 24、72 或 168 小时，非交易日也计入。`all` 不限制时间。
- `depth` 为 `compact`、`standard`（默认）、`extended` 时，分别最多返回 5、10、20 条。前两档发起一次上游请求，扩展档还会并行发起补充检索，整次查询等待两者完成。
- `types` 缺省时包含新闻 `news`、公告 `announcement`、研报 `report` 和外部内容 `external`。指定时必须是非空数组。
- `sort` 默认 `default`，保持检索顺序。`newest` 和 `oldest` 按发布时间排序，同一时间保持原顺序，无法确定时间的条目排在最后。

### 从检索词到结果

网关向 `https://mkapi2.dfcfs.com/finskillshub/api/claw/news-search` 发送包含 `query` 的 JSON，使用 `apikey` 请求头。时间范围会加入检索词，网关还会对结果再按时间过滤。上游不直接接收客户端的网关 token。

1. 从上游结果中提取标题、摘要、来源、类型、时间与链接。跳过无标题条目，去除文本内的 HTML，仅保留 HTTP(S) 链接。无时区的上游发布时间按 UTC+8 解析，响应中的 `publishedAt` 和 `retrievedAt` 为 UTC ISO 时间。
2. 扩展检索时交替合并两组结果。规范化标题、链接或上游代码任一匹配即视为重复，保留先出现的条目。
3. 先按类型、再按时间过滤。限制时间时，过期或时间不明的结果放入 `outOfRangeItems`，不会用来凑足主列表条数。两组分别排序并截取。
4. 结果按规范化请求缓存在当前网关进程；`types` 顺序不影响缓存。命中时保留原检索时间，`meta.cached` 为 `true`。

| 响应字段 | 含义 |
| --- | --- |
| `items` | 符合条件的结果。每项有 `id`、`title`、`summary`、`source`、`type`，可带 `publishedAt` 和 `url`。 |
| `outOfRangeItems` | 类型匹配但不在时间范围内的结果，最多 20 条。 |
| `stats` | `upstreamCount`、`duplicateCount`、`filteredTypeCount`、`outOfRangeCount`、`returnedCount` 分别统计上游条数、去重数、类型过滤数、时间范围外条数和主列表返回数。 |
| `meta` | `provider`、`sort`、`timeRange`、`depth`、`retrievedAt` 和 `cached`。 |

### 排错

| 现象 | 检查项 |
| --- | --- |
| `200` 但无结果 | 检查 `stats`、范围外列表和类型条件；上游也可能返回空列表。 |
| `400` / `401` | 检查参数、个股名称与代码，或网关 Bearer token。 |
| `429` | 区分网关限流、上游限流和妙想当日额度耗尽。 |
| `501` | 当前进程未配置妙想检索，检查实际加载的环境文件。 |
| `502` / `504` | 上游请求失败、返回异常或超时。若客户端先报超时，核对客户端、反向代理与网关各自的超时设置。 |

实现见[参数校验](../src/validation.ts)、[妙想适配器](../src/providers/mxNews.ts)和[模拟上游测试](../test/mxNews.test.ts)。测试不需要真实密钥。
