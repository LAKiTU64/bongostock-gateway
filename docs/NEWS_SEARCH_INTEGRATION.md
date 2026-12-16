# 资讯检索：配置与接口

客户端的「资讯」页和证券详情的资讯入口都通过 `POST /v1/news/search` 查询。网关根据请求生成检索词，访问东方财富妙想 `news-search`，再过滤、排序并返回结果。它不定时扫描公告，也不向盯盘服务发送事件。

## 启用与验证

在网关进程环境中配置下表变量。使用仓库的 systemd 模板时，修改 `/etc/bongostock-gateway.env` 后重启对应服务。客户端不需要、也不应持有上游密钥。

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| `MX_APIKEY` | 空 | 为空时不启用资讯，行情、盯盘和视频仍可使用。 |
| `BONGOSTOCK_NEWS_TIMEOUT_MS` | 15000 | 单次上游请求超时，范围 2000～60000 毫秒。 |
| `BONGOSTOCK_NEWS_CACHE_MS` | 300000 | 检索结果缓存时间，范围 10000～3600000 毫秒。 |

1. 用自己的网关 token 访问 `GET /v1/capabilities`。`news.enabled=true` 表示网关配置了资讯服务，不代表上游密钥有效或仍有额度。
2. 带 `Authorization: Bearer <token>` 和 `Content-Type: application/json` 请求 `POST /v1/news/search`。最小验证可用 `{"scope":"market","depth":"compact"}`。完整命令见[部署指南](SERVER_DEPLOYMENT.md#6-安装并启动-systemd-服务)。
3. 检查 `meta.provider`、`meta.cached`、`stats` 和 `items`。验证真实上游时，缓存命中不能证明密钥仍有效。不要将网关 token、上游密钥或包含凭据的请求头写入日志。

## 查询条件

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

## 从检索词到结果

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

## 排错

| 现象 | 检查项 |
| --- | --- |
| `200` 但无结果 | 检查 `stats`、范围外列表和类型条件；上游也可能返回空列表。 |
| `400` / `401` | 检查参数、个股名称与代码，或网关 Bearer token。 |
| `429` | 区分网关限流、上游限流和妙想当日额度耗尽。 |
| `501` | 当前进程未配置资讯服务，检查实际加载的环境文件。 |
| `502` / `504` | 上游请求失败、返回异常或超时。若客户端先报超时，核对客户端、反向代理与网关各自的超时设置。 |

实现见[参数校验](../src/validation.ts)、[妙想适配器](../src/providers/mxNews.ts)和[模拟上游测试](../test/mxNews.test.ts)。测试不需要真实密钥。
