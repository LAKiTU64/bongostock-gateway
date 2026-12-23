# BongoStock Gateway

[BongoStock](https://github.com/LAKiTU64/bongostock) 的配套网关，为桌面客户端和 Web 自选管理页提供行情、自选同步、星标盯盘、资讯、个股分析和 B 站视频服务。盯盘由网关采样并记录，桌宠退出后也能继续工作。网关不执行交易。

[运行和部署](docs/SERVER_DEPLOYMENT.md) · [HTTP API](API.md) · [资讯配置](docs/NEWS_SEARCH_INTEGRATION.md) · [第三方声明](THIRD_PARTY_NOTICES.md)

## 客户端可以使用哪些服务

| 服务 | 主要入口 | 使用条件和行为 |
| --- | --- | --- |
| 连接 | `GET /healthz`、`GET /v1/capabilities` | 前者只检测进程是否响应；后者验证 token 并返回协议及功能标志。 |
| 行情 | `/v1/search`、`/v1/quotes`、`/v1/trends`、`/v1/klines` | 证券搜索、报价、分时、5 日、日 K 与成交量。分时按分钟返回量额，客户端计算累计量和历史同期倍数。 |
| 自选 | `/watchlist`、`/v1/watchlist` | 浏览器和客户端共用分组。每个账号最多 50 组、300 只不同证券，分组名最长 20 个字符。保留最近 10 份自选快照。 |
| 盯盘 | `/v1/watchlist/monitor`（GET、POST） | 仅跟踪已加星的沪深自选股，按账号保存星标、规则、事件和已读位置。 |
| 资讯 | `GET /v1/news/feed`、`/v1/news/security`、`/v1/news/article`、`/v1/news/image` | 东方财富要闻、去重快讯、按证券代码获取的关联报道，以及按需加载的正文和配图。使用网关鉴权，无需妙想密钥。 |
| 个股分析 | `POST /v1/analysis` | 用户主动查看沪深 A 股近期走势或基本面。数据与解读分开请求，无 DeepSeek 密钥时仍提供数据、财务报表对照与来源。 |
| 旧版资讯检索 | `POST /v1/news/search` | 供旧客户端使用。网关配置 `MX_APIKEY` 后启用，与新版资讯独立。 |
| 视频 | `/v1/feeds`、`/v1/feeds/weekly/issues`、`/v1/media/*` | 推荐、每周必看、排行、关注、封面和播放。视频流支持 Range 请求，服务器解析媒体地址，不接受任意 URL。 |
| 视频信息 | `GET /v1/bili/info?bvid=…` | 使用 Bearer 认证，按需返回 `bvid`、完整标题 `title`、简介 `description`，以及可用的 `author` 和 `publishedAt`（ISO 8601）。 |
| B 站账号 | `/v1/bili/*` | 扫码登录、分 P、稍后再看、云端历史、进度上报和只读收藏。Cookie 保存在网关，客户端使用账号标识和会话版本访问个人内容。 |

`/v1/stock`、`/v1/stocks`、`/v1/inspect` 提供单只、批量与诊断接口。行情源参数、K 线周期和复权方式见 [API 说明](API.md#stock-api-风格扩展)。

## 配合 BongoStock 1.5.0 使用

自建服务请先更新网关，再更新客户端。现有账号、token 和盯盘记录可以沿用。要闻、快讯与个股资讯不需要妙想密钥。还在使用 1.4.1 的设备如需继续搜索资讯，请保留原有的 `MX_APIKEY`。各项功能的验证方法见[升级检查](docs/SERVER_DEPLOYMENT.md#客户端升级检查)。

**可选的 AI 解读**：按[部署指南](docs/SERVER_DEPLOYMENT.md#配置个股分析可选)运行[配置脚本](deploy/configure-deepseek.py)。每个网关配置一把专用密钥，不更改用户登录方式。「分析」优先读缓存；「重新分析」可以明确替换已读过的报告。只有这两个按钮可以启动新一轮 DeepSeek 思考和生成。打开或刷新分析页、浏览资讯、查看依据、星标、盯盘及读取任务状态均不触发生成。

网关提供数据和可核对的材料，不预写结论。走势覆盖最多 60 个交易日，点击分析时另取当日分时数据，按可用情况加入同业、换手和事件背景；基本面区分累计与单季，可补充分业务数据、公司对报表变动的解释和估值参照。模型直接写 Markdown 解读，网关另行提供「查看依据」中的表格、公告节选和原文链接。两类解读都区分取材和生成时间，并按实际公开时间补充公告。定增等事项优先取主文件，保留审批状态、发行条件和资金用途。重新生成时仍可读上份报告；更新失败或截断不覆盖完整报告，不自动重试。

## 本地运行

需要 Node.js 20.9 或更高版本、pnpm。自选、盯盘和 B 站会话保存在文件中，不需要单独安装数据库。个股分析报告只缓存在网关进程内，重启后不会自动重新生成。请保留平台可选依赖，以便 sharp 处理资讯大图。在仓库根目录执行：

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
node --test test/shared-preview.test.mjs
```

以下示例适用于 macOS 或 Linux，使用 OpenSSL 生成随机 token，只监听 `127.0.0.1:8787`。配置与数据保存在用户目录，不进入仓库。首次运行会创建私有配置文件，再次启动沿用该文件。

```sh
(
  set -eu
  umask 077
  state="$HOME/.local/share/bongostock-gateway"
  mkdir -p "$state"
  if [ ! -e "$state/token" ]; then
    openssl rand -hex 32 > "$state/token"
  fi
  BONGOSTOCK_TOKEN="$(cat "$state/token")"
  export BONGOSTOCK_TOKEN
  export BONGOSTOCK_HOST=127.0.0.1 BONGOSTOCK_PORT=8787 BONGOSTOCK_TRUST_PROXY=false
  export BONGOSTOCK_WATCHLIST_FILE="$state/watchlist.json"
  export BONGOSTOCK_BILI_SESSION_FILE="$state/bili-session.json"
  node dist/src/index.js
)
```

在另一个终端执行 `curl --fail http://127.0.0.1:8787/healthz`。连接桌面客户端时使用 `http://127.0.0.1:8787` 和本机私有文件 `~/.local/share/bongostock-gateway/token` 中的 token，不要分享该文件。要从文件加载固定配置，可按 [.env.example](.env.example) 填写本机可写路径和独立凭据，在 Node.js 22 下使用 `node --env-file=.env dist/src/index.js`。`pnpm start` 本身只读取进程环境变量。

## 账号与同步

- `BONGOSTOCK_TOKEN` 对应主用户。通过 `BONGOSTOCK_USER_TOKENS` 为其他人配置固定用户 ID 和独立 token。每个 token 至少 16 个字符，不能重复。轮换 token 时保持用户 ID 不变，详见[用户管理](docs/SERVER_DEPLOYMENT.md#多用户-token)。
- 同一账号的设备共享自选、星标、到价规则、已读进度、快照和 B 站登录。浏览器打开 `/watchlist` 后输入自己的 token 管理自选。不要将主用户 token 分给其他人。
- 客户端上传整表时使用 `POST /v1/watchlist/replace-all`，附上上次读取的 `baseUpdatedAt`。发生 `409` 冲突时先核对当前状态。自选快照仅包含分组、证券及名称映射，不会恢复盯盘或 B 站数据。
- 登录 B 站后可以读取关注、历史和收藏，在稍后再看中添加或移除单个视频。播放完成不会自动删除。历史、进度、收藏与稍后再看都需要当前登录的 `mid` 和 `revision`，切换账号后应重新获取。

## 星标盯盘

网关在沪深交易时段按约 10 秒的间隔合并查询各账号的星标证券，按行情时间判断价格异动，必要时用当日分时收盘价补缺。成交量只用于展示，不触发事件。未收到的瞬时价格变化可能无法捕捉。

快速涨跌和反转默认开启；相对昨收每 3% 一档的日涨跌幅可选。到价规则按指定方向触发一次后自动删除。同一笔行情同时满足多个条件时合并成一条记录。「仅记录」不会停止采样。每个账号保留最近 5 个有采样的交易日、最多 3000 条。详见[阈值、去重与到价规则](API.md#星标盯盘)。

网关逐条保留触发记录，并为同向异动和剧烈震荡标记时间段。段内重复触发只更新记录，不反复提醒桌宠。到价、日涨跌幅新档位和明显突破震荡区间的提醒不受段内静默影响。

## 部署与预览

[部署指南](docs/SERVER_DEPLOYMENT.md)提供 Ubuntu、systemd、Nginx、HTTPS、数据备份和凭据轮换步骤。主进程默认监听回环地址 `127.0.0.1:8787`，通过反向代理对外提供 HTTPS。

可选的[共享账号预览](docs/SERVER_DEPLOYMENT.md#共享账号预览)只供主用户使用。预览版使用独立的 token，与正式主账号共用自选分组、星标名单和 B 站数据。到价提醒、盯盘设置、异动记录和已读位置各自保存。需要完全隔离测试数据时，使用独立账号或独立网关。

## 请求限制与隐私

- JSON 接口使用 Bearer token。媒体请求可用查询参数 `token`；自选管理可用浏览器会话。B 站账号接口只接受 Bearer。不要记录包含凭据的完整请求地址或请求头。
- 默认每个账号和来源 IP 每分钟 120 次，媒体请求使用独立的 20 倍配额。请求正文上限为 64 KiB，播放进度和稍后再看写入上限各为 4 KiB。
- 报价一次默认最多 300 个代码（`BONGOSTOCK_MAX_CODES` 可设 1～1000），不影响自选容量。报价、分时和 K 线分别缓存约 5 秒、30 秒和 5 分钟。信息流默认缓存 10 分钟，每周必看期数目录缓存 12 小时，视频直链和封面地址默认缓存 30 分钟。
- 跨设备使用 HTTPS。网关和对应上游可看到完成请求所需的证券代码、检索词或视频标识。行情和内容的可用性取决于各提供方。不要将凭据、会话、用户数据、证书私钥或请求日志提交到仓库。

项目代码使用 [MIT 许可证](LICENSE)。依赖、字标及上游服务说明见[第三方声明](THIRD_PARTY_NOTICES.md)。
