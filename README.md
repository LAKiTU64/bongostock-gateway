# bongostock-gateway

一个供 BongoStock 使用的轻量行情、盯盘、资讯与视频网关。它不做交易，也不把 Token、妙想 API Key 或 B 站登录凭据写入 Git。服务端内部调用 `stock-api@2.7.3`，为分时和 5 日补充东方财富→腾讯备用数据源，并可选转发东方财富妙想 `news-search`。视频列表、封面、扫码登录和播放均由本网关转发，客户端不直连 B 站。

## 当前接口

实现 BongoStock 外接行情协议 v1，并额外提供接近 `stock-api` Node API 的服务端接口：

- `GET /healthz`：无鉴权健康检查；
- `GET /v1/capabilities`；
- `POST /v1/quotes`；
- `POST /v1/search`；
- `POST /v1/trends`；
- `POST /v1/klines`。
- `POST /v1/news/search`：可选的服务端资讯检索；需要配置 `MX_APIKEY`。

扩展接口：

- `POST /v1/stock`：单只报价；
- `POST /v1/stocks`：批量报价；
- `POST /v1/inspect`：单只诊断；
- `source` 可选 `auto`、`tencent`、`sina`、`eastmoney`；
- K 线支持 `day`、`week`、`month` 及 `none`、`qfq`、`hfq` 复权参数。

自选管理：

- `GET /v1/watchlist/monitor`、`POST /v1/watchlist/monitor`：管理星标、盯盘规则、到价提醒和已读位置。客户端离线时网关仍可记录异动。见 [盯盘 API](API.md#星标盯盘)。
- `GET /v1/watchlist`：读取全部分组与名称映射；带 `?since=<updatedAt>` 且无变化时返回 `{"unchanged":true,"updatedAt":...}`，供客户端增量轮询；
- `POST /v1/watchlist/replace-all`：整表覆盖（客户端全量同步用）；需带 `baseUpdatedAt` 做乐观锁，多终端冲突返回 `409` 并附带当前云端状态；
- `POST /v1/watchlist/groups`、`DELETE /v1/watchlist/groups/{id}`：增删分组；
- `POST /v1/watchlist/groups/{id}/codes`、`DELETE /v1/watchlist/groups/{id}/codes/{code}`：增删股票；
- `GET /v1/watchlist/backups`、`POST /v1/watchlist/restore`：查看每次写入后的自动快照（最多 10 份）并回滚到其中一份；回滚本身也是一次写入，会推进 `updatedAt` 并同步到客户端；
- 每个用户有独立的自选文件和备份，结构与桌面客户端一致，添加股票时服务端自动解析证券名称；
- `GET /watchlist`：无鉴权的自选管理页面，浏览器输入与客户端相同的 Bearer Token 即可增删查，支持星标盯盘、拖动分组与组内证券重排，与使用相同 token 的客户端同步。

`/v1/quotes`、`/v1/search`、`/v1/klines` 和 `/v1/trends` 保持 BongoStock 客户端现有调用方式不变。客户端是否使用扩展接口由客户端自行决定。

信息流与媒体（可选，给客户端的信息流面板用）：

- `GET /v1/feeds`：支持 B 站推荐（`rcmd`）、每周必看（`weekly`）、排行（`rank`）、关注视频（`dynamic`）；兼容热门（`bili`）与 V2EX 热门（`v2ex`）；
- `GET /v1/feeds/weekly/issues`：返回上游真实的每周必看期数目录（按期号降序、不推算不补齐），缓存 12 小时，`refresh=1` 强制刷新；选定后请求 `/v1/feeds?source=weekly&weeklyNumber=N`，指定期数不可用时直接报错，不会偷偷回退到最新一期；
- `GET /v1/media/stream`：代理 B 站视频字节流，支持 `Range` 透传，供 `<video>` 直接播放；缺少 `cid` 时按 `bvid` 查询；
- `GET /v1/media/cover`：按 `bvid` 代理压缩封面图；
- 只接受结构化参数，**不接受任意 URL**，避免网关被当成开放代理；
- 客户端默认使用 `qn=16`（360P）；实际可用画质取决于上游返回结果与账号权限，不保证所有视频都可播放；
- 排行不可用时可回退热门，响应通过 `fallbackSource` 和 `notice` 明确标注；
- 推荐与关注缓存按登录凭据隔离，刷新会清除该来源已缓存的分页。

B 站账号：

- `GET /v1/bili/qrcode`、`GET /v1/bili/qrcode/poll`：生成二维码并查询扫码状态；
- `GET /v1/bili/status`、`DELETE /v1/bili/session`：查询或退出当前 token 对应的 B 站会话；
- `GET /v1/bili/watch-later`：每页读取 20 条稍后再看记录，包含分 P 标识和观看进度。`POST /v1/bili/watch-later` 仅在用户点击时添加或移除单个视频，播放结束不自动移除；
- `GET /v1/bili/history`：只读云端观看历史，游标分页（`cursor` 由服务端签名并绑定账号与登录代际），返回每个视频最近观看的分 P 与进度；须携带状态接口的 `mid` / `revision`；
- `POST /v1/bili/progress`：上报分 P 播放进度与本次会话实际播放秒数，正文上限 4 KiB；只尝试一次、不自动重试副作用，请求期间换号返回 `409`；
- `GET /v1/bili/parts`：按 `bvid` 查询多 P 视频的分 P 列表与时长，供选集与续播校验；
- `GET /v1/bili/favorites/folders`、`GET /v1/bili/favorites/videos`：携带状态接口返回的 `mid` / `revision`，只读浏览自己创建的收藏夹和其中的普通视频，包括当前账号可读的私密夹；每页 20 条资源，最多 50 页，过滤失效/非视频资源与达到加载上限时会明确返回 `notice`；
- 收藏列表不缓存，每页重新校验收藏夹归属；请求固定使用捕获的 Cookie，换号后的迟到成功或失败返回 `409`。收藏不提供增删操作，列表不逐条补查 `cid`，封面和播放继续使用现有网关媒体路径；
- 扫码后的登录凭据保存在该用户专属的会话文件中，权限为 `600`；
- 每个用户单独扫码登录。同一 token 的多台设备共用 B 站会话。未登录可查看游客推荐、每周必看和排行；关注视频、稍后再看、账号收藏与云端观看历史需要登录。账号登录状态过期后需重新扫码。收藏采用社区记录的网页 API，本地测试使用模拟上游，不代表真实账号或私密夹已验收。

JSON `/v1/` 请求需要 `Authorization: Bearer <token>`；媒体接口另支持 query `token`，自选管理接口支持 `bs_session` Cookie。账号接口只接受 Bearer，不接受这两种替代方式。服务日志只记录方法、路径、状态码和耗时，不记录正文、查询参数或凭据。

协议字段和示例见 [BongoStock 外接行情协议](https://github.com/LAKiTU64/bongostock/blob/main/docs/EXTERNAL_MARKET_API_V1.md)。
完整 HTTP 路由、扩展参数和错误状态见 [API.md](API.md)。

## 为其他人分配 token

`BONGOSTOCK_TOKEN` 对应主用户，继续使用 `BONGOSTOCK_WATCHLIST_FILE` 和 `BONGOSTOCK_BILI_SESSION_FILE` 指定的文件。其他用户通过 `BONGOSTOCK_USER_TOKENS` 配置。为每人指定一个固定的用户 ID 和一个单独生成的随机 token，重启网关后生效。

每人的自选股、备份和 B 站会话都单独保存。用户可以在自己的电脑和 Web 管理页使用同一个 token。新增用户、轮换或撤销 token 的方法见[服务器部署文档](docs/SERVER_DEPLOYMENT.md#多用户-token)。

## 本地开发

需要 Node.js 20 或更高版本。项目不依赖数据库或原生编译扩展：

```bash
pnpm install
copy .env.example .env   # PowerShell；macOS/Linux 使用 cp
# 在 .env 中设置至少 16 位的 BONGOSTOCK_TOKEN；资讯功能还需要 MX_APIKEY
pnpm typecheck
pnpm test
pnpm build
pnpm start
```

本地测试：

```bash
curl http://127.0.0.1:8787/healthz
curl -H "Authorization: Bearer $BONGOSTOCK_TOKEN" http://127.0.0.1:8787/v1/capabilities
```

扩展接口示例：

```bash
curl -X POST http://127.0.0.1:8787/v1/stocks \
  -H "Authorization: Bearer $BONGOSTOCK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"codes":["SH000001","SZ399001"],"source":"auto"}'

curl -X POST http://127.0.0.1:8787/v1/klines \
  -H "Authorization: Bearer $BONGOSTOCK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"code":"SH000001","period":"week","count":30,"adjust":"none","source":"tencent"}'
```

## 生产部署概览

推荐 Ubuntu 24.04、systemd、Nginx 和 HTTPS：

从空服务器安装、首次签发 IP HTTPS 证书、自动续期、更新和 Token 轮换的完整步骤见 [`docs/SERVER_DEPLOYMENT.md`](docs/SERVER_DEPLOYMENT.md)。

1. 代码放在 `/opt/bongostock-gateway`；
2. 由管理员安装依赖和构建；
3. 运行用户使用无登录权限的 `bongostock`；
4. Node 只监听 `127.0.0.1:8787`；
5. Nginx 对外提供 443 并反代到 Node；
6. Token 放在 `/etc/bongostock-gateway.env`，权限设为 `600`；
7. 阿里云防火墙只需开放 80/443，8787 不对公网开放。

模板：

- `deploy/bongostock-gateway.service`
- `deploy/nginx.conf`

## 限制与隐私

- 报价最多 300 个代码（可用 `BONGOSTOCK_MAX_CODES` 环境变量调整，范围 1～1000）；
- 请求正文最大 64 KiB；
- 默认每个客户端每分钟最多 120 个请求；
- 报价缓存约 5 秒，趋势缓存约 30 秒，日 K 缓存约 5 分钟；
- 信息流缓存约 10 分钟，每周必看期数目录缓存 12 小时；视频直链与封面地址各缓存约 30 分钟；
- `/v1/media/*` 使用独立限流桶，配额为每分钟请求数的 20 倍，不与行情争用；
- 单路 360P 视频约 370 kbps，720P 约 1 Mbps；视频流不设服务端超时，客户端断开时同步断开上游；
- 每位用户最多 50 个自选分组，所有分组合计最多 300 只不同证券，分组名最长 20 字符；
- HTTP 会暴露请求正文，跨设备部署应使用 HTTPS；
- HTTPS 可以保护传输内容，但服务器和上游行情源仍能看到请求的证券代码；
- 上游行情接口的准确性、稳定性和使用许可由使用者自行确认；
- 不要提交真实 `.env`、证书、私钥、日志、服务器地址或本地皮肤包。

## 许可证

本项目代码使用 MIT License。`stock-api` 及上游行情数据源保留各自的许可证和使用条款，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 部署文档

- 完整服务端部署：[`docs/SERVER_DEPLOYMENT.md`](docs/SERVER_DEPLOYMENT.md)
- 妙想资讯服务端集成：[`docs/NEWS_SEARCH_INTEGRATION.md`](docs/NEWS_SEARCH_INTEGRATION.md)
- HTTP API：[`API.md`](API.md)
- 客户端外接协议：[`bongostock/docs/EXTERNAL_MARKET_API_V1.md`](https://github.com/LAKiTU64/bongostock/blob/main/docs/EXTERNAL_MARKET_API_V1.md)
