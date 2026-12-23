# BongoStock Gateway 服务端部署

本文给出一套从空白 Ubuntu 24.04 服务器部署 `bongostock-gateway` 的完整流程。目标结构为：Nginx 对公网提供 HTTP/HTTPS，Node.js 仅监听 `127.0.0.1:8787`，systemd 使用无登录权限的 `bongostock` 用户运行服务。

文中的 `<PUBLIC_IP_OR_DOMAIN>`、`<PUBLIC_IP>` 和 Token 都是占位符。不要把真实 Token、证书私钥、服务器地址或 `/etc/bongostock-gateway.env` 提交到 Git。

## 1. 架构和端口

```text
BongoStock 客户端
        │ HTTPS 443
        ▼
      Nginx ───── HTTP 80（ACME 验证和跳转）
        │ HTTP 127.0.0.1:8787
        ▼
bongostock-gateway ───── 行情 / 星标盯盘 / 东方财富资讯 / B 站视频
        └─────────────── 按账号保存自选、快照、盯盘状态和 B 站会话
```

云防火墙只开放：

- TCP 22：SSH，建议限制为自己的公网出口 IP；
- TCP 80：Let's Encrypt HTTP-01 验证和 HTTPS 跳转；
- TCP 443：客户端 API。

不要向公网开放 8787 或可选的预览端口 8788。

## 2. 前置条件

以下命令默认通过具有 `sudo` 权限的管理账号执行。推荐 Ubuntu 24.04、Git、Nginx、Python venv、OpenSSL、Node.js 22 LTS 和 pnpm；项目最低支持 Node.js 20.9。

```bash
sudo apt update
sudo apt install -y git nginx ca-certificates curl openssl python3 python3-venv
node --version
```

如果 Node.js 低于 20.9，先通过可信的软件源安装 Node.js 22 LTS，再继续。启用 pnpm：

```bash
sudo corepack enable
pnpm --version
```

## 3. 创建低权限运行用户

管理员负责安装、更新和构建；应用进程不需要 root 权限：

```bash
sudo useradd --system --home /var/lib/bongostock-gateway --create-home --shell /usr/sbin/nologin bongostock
sudo install -d -o bongostock -g bongostock -m 750 /var/lib/bongostock-gateway
```

`bongostock` 不能交互登录，也不能修改系统、Nginx 或证书。即使 Node 进程出现漏洞，影响面也比直接以 root 运行小。

## 4. 克隆、测试并构建

```bash
sudo git clone https://github.com/LAKiTU64/bongostock-gateway.git /opt/bongostock-gateway
cd /opt/bongostock-gateway
sudo corepack pnpm install --frozen-lockfile
sudo corepack pnpm typecheck
sudo corepack pnpm test
sudo corepack pnpm build
sudo node --test test/shared-preview.test.mjs
sudo chown -R root:root /opt/bongostock-gateway
sudo chmod -R a+rX /opt/bongostock-gateway
```

代码由 root 所有，运行用户只读。这样服务不能自行覆盖可执行代码。资讯大图转码使用 sharp，请在目标系统安装依赖，不要跨平台复制 `node_modules` 或禁用平台可选依赖。网关测试包含真实编码与解码检查。

## 5. 创建 Token 和环境文件

以下命令仅用于全新安装，会创建只有 root 可读的 systemd 环境文件。更新已有服务时保留原文件，按需对照 [.env.example](../.env.example) 增补参数。

```bash
TOKEN_VALUE="$(openssl rand -hex 32)"
sudo install -m 600 -o root -g root /dev/null /etc/bongostock-gateway.env
sudo sh -c "cat > /etc/bongostock-gateway.env" <<EOF
BONGOSTOCK_TOKEN=${TOKEN_VALUE}
BONGOSTOCK_HOST=127.0.0.1
BONGOSTOCK_PORT=8787
BONGOSTOCK_REQUEST_TIMEOUT_MS=8000
BONGOSTOCK_TRUST_PROXY=true
BONGOSTOCK_RATE_LIMIT_PER_MINUTE=120
BONGOSTOCK_WATCHLIST_FILE=/var/lib/bongostock-gateway/watchlist.json
BONGOSTOCK_BILI_SESSION_FILE=/var/lib/bongostock-gateway/bili-session.json
MX_APIKEY=
BONGOSTOCK_NEWS_TIMEOUT_MS=15000
BONGOSTOCK_NEWS_CACHE_MS=300000
EOF
unset TOKEN_VALUE
```

通过受信渠道将 token 交给对应账号使用者，不要将环境文件、token 或会话文件发到聊天、Issue、日志或截图中。新版资讯无需额外密钥。若要保留旧客户端的妙想检索，网关仍可配置 `MX_APIKEY`，详见[资讯集成](NEWS_SEARCH_INTEGRATION.md)。密钥只由网关持有。

## 6. 安装并启动 systemd 服务

```bash
sudo install -m 644 deploy/bongostock-gateway.service /etc/systemd/system/bongostock-gateway.service
sudo systemctl daemon-reload
sudo systemctl enable --now bongostock-gateway
sudo systemctl status bongostock-gateway --no-pager
```

本机验证：

```bash
curl --fail http://127.0.0.1:8787/healthz
TOKEN_VALUE="$(sudo sed -n 's/^BONGOSTOCK_TOKEN=//p' /etc/bongostock-gateway.env)"
curl --fail -H "Authorization: Bearer ${TOKEN_VALUE}" http://127.0.0.1:8787/v1/capabilities
unset TOKEN_VALUE
```

`/healthz` 只证明进程响应。`/v1/capabilities` 应返回 `watchlist: true` 和 `monitor: true`。可用相同鉴权头访问 `GET /v1/watchlist/monitor?brief=1` 检查盯盘摘要，用 `GET /v1/bili/status` 检查账号接口，未登录时返回 `logged: false` 属于正常情况。

新版资讯检查 `newsFeed.sections` 和 `newsFeed.security`，然后分别验证要闻、快讯和单只证券的 `status`、`checkedAt` 和 `items`。此操作会在缓存未命中时请求东方财富。先更新网关，再切换客户端；不需要迁移账号数据。

```bash
TOKEN_VALUE="$(sudo sed -n 's/^BONGOSTOCK_TOKEN=//p' /etc/bongostock-gateway.env)"
for route in 'feed?section=headlines' 'feed?section=wire' 'security?code=SZ002428'; do
  curl --fail --silent --show-error -H "Authorization: Bearer ${TOKEN_VALUE}" \
    "http://127.0.0.1:8787/v1/news/${route}" |
    node -e 'const r = JSON.parse(require("node:fs").readFileSync(0, "utf8")); console.log(process.argv[1], r.status, r.checkedAt, r.items.length)' "$route"
done
unset TOKEN_VALUE
```

仅兼容旧客户端时验证妙想检索：配置后 `news.enabled` 应为 `true`。以下请求可能消耗妙想额度：

```bash
TOKEN_VALUE="$(sudo sed -n 's/^BONGOSTOCK_TOKEN=//p' /etc/bongostock-gateway.env)"
curl --fail -X POST http://127.0.0.1:8787/v1/news/search \
  -H "Authorization: Bearer ${TOKEN_VALUE}" \
  -H "Content-Type: application/json" \
  -d '{"scope":"market","preset":"overview","timeRange":"1d","sort":"default","depth":"compact"}'
unset TOKEN_VALUE
```

确认只监听回环地址：

```bash
sudo ss -ltnp | grep 8787
```

结果应包含 `127.0.0.1:8787`，不应出现 `0.0.0.0:8787`。

### 配置个股分析（可选）

新版网关无需额外密钥即可提供日线、财报和依据。解读使用单独的 `BONGOSTOCK_DEEPSEEK_API_KEY`，不读取通用的 `DEEPSEEK_API_KEY`、妙想或其他应用的凭据。所有已通过网关鉴权的账号共用该额度；不要将此密钥发给用户或填入客户端的 Token 栏。

在使用本文 systemd 模板的服务器上，更新网关后，在仓库根目录执行：

```bash
sudo python3 deploy/configure-deepseek.py
```

也可从本机用 `--ssh` 加上已有的 root SSH 主机别名运行同一个脚本，远端无需预先复制脚本。它只在远端终端中读取隐藏输入，不接受命令行密钥。留空取消。脚本会通过 [DeepSeek 模型列表](https://api-docs.deepseek.com/zh-cn/api/list-models/) 检查该密钥能否访问 `deepseek-flash`，不生成内容；成功后原子更新 `/etc/bongostock-gateway.env`，保留其他配置，权限为 `0600`。不重启未运行的服务。对正在运行且支持个股分析的正式网关和可选预览网关逐一重启，检查 `/healthz` 和已鉴权的 `/v1/capabilities`。失败时恢复旧配置并重启已处理的服务。旧版网关只保存密钥，升级启动后才可使用。

添加 `--check` 只核验现有密钥、服务状态及功能标志，不修改配置或重启服务。模型列表通过不代表余额充足，也不是生成测试。重复运行不带 `--check` 的脚本即可轮换密钥。正式与预览使用同一个环境文件，各进程独立缓存。重启会暂时中断请求；请勿在预览环境文件中另设同名密钥。

浏览或刷新分析页、查看依据、盯盘或星标不会调用模型。「分析」复用同版本完整解读，用户主动点击「重新分析」可替换当前解读。两者均复用进行中的任务。启动新任务时，网关使用 `deepseek-flash` 的[思考模式](https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/)（`high`）直接生成 Markdown 正文。单次生成预算为 16,384 个 token，超时为 240 秒。走势通常用一次 [DeepSeek 网页搜索](https://api-docs.deepseek.com/zh-cn/guides/search/) 和一次对话生成，基本面只调用一次对话生成。新分析按需读取腾讯日线、当日分时和指数对照，以及东财公开的行业、估值、报表、经营分析及公告正文，不需要额外密钥。可选来源缺失时减少材料，不额外调用模型补全。服务端只提供公开的证券标识、财务/市场事实和相关资料摘录，不发送自选组合、账号 Token 或盯盘记录。生成失败不自动重试，客户端以只读请求分段等待结果，单次等待不超过 12 秒。网关拒绝旧版客户端自动发送的 `interpret`，建议配套更新客户端，以显示手动分析按钮。详见[个股分析接口](../API.md#post-v1analysis)。

每次实际启动解读时，任务结束后输出一条 `analysis.generation` 诊断记录。`version` 是数据版本的前 12 位，`kind` 区分走势和基本面，`stage` 区分材料收集和生成，`finish` 是上游结束原因，`outcome` 是网关处理结果。可用时记录上游错误状态、耗时、正文字数和输入、命中缓存、生成、推理及总 token 用量。未收到用量时不填零。记录不包含密钥、证券代码、提示词、正文或思考过程。如果生成截断但已有正文，网关保留部分解读，除非已有完整报告可继续使用。未返回正文的超限请求报 `limit`，不自动重试。

## 7. 配置 Nginx 和 HTTPS

媒体地址可能带有 `token` 查询参数。配置反向代理和日志采集时避免记录完整地址、Cookie 和鉴权头。[主站模板](../deploy/nginx.conf)继承 Nginx 的日志设置，请在正式接入前确认实际日志格式。可在代理请求的 `location` 中关闭访问日志，或采用只记录方法、`$uri`（不含查询串）、状态和耗时的格式。

### 7.1 有域名

先把域名 A 记录指向服务器公网 IP。安装 Certbot 后，用标准 HTTP-01 流程签发证书，再将 `deploy/nginx.conf` 中的 `api.example.com` 全部替换为域名。

### 7.2 只有固定公网 IPv4

Let's Encrypt 的 IP 证书使用 `shortlived` profile，有效期约 160 小时，因此必须配置自动续期。以下流程要求 Certbot 5.4 或更高版本：

```bash
sudo python3 -m venv /opt/certbot
sudo /opt/certbot/bin/pip install --upgrade pip certbot
/opt/certbot/bin/certbot --version
sudo install -d -o www-data -g www-data -m 755 /var/www/certbot
```

先创建仅 HTTP 的临时站点，以便完成首次验证。把 `<PUBLIC_IP>` 替换为服务器公网 IPv4：

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name <PUBLIC_IP>;

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/certbot;
        default_type text/plain;
        try_files $uri =404;
    }

    location / {
        return 404;
    }
}
```

保存为 `/etc/nginx/sites-available/bongostock-gateway`，然后：

```bash
sudo ln -sfn /etc/nginx/sites-available/bongostock-gateway /etc/nginx/sites-enabled/bongostock-gateway
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx
```

申请 IP 证书：

```bash
PUBLIC_IP="<PUBLIC_IP>"
sudo /opt/certbot/bin/certbot certonly \
  --preferred-profile shortlived \
  --ip-address "$PUBLIC_IP" \
  --webroot --webroot-path /var/www/certbot \
  --cert-name "$PUBLIC_IP"
```

随后将 `deploy/nginx.conf` 复制到 `/etc/nginx/sites-available/bongostock-gateway`，把其中所有 `api.example.com` 替换为公网 IP，再检查和重载：

```bash
sudo nginx -t
sudo systemctl reload nginx
curl --fail "https://${PUBLIC_IP}/healthz"
```

## 8. 配置证书自动续期

仓库已提供续期 service、timer 和成功续期后的 Nginx reload hook：

```bash
sudo install -m 755 deploy/bongostock-certbot-deploy.sh /usr/local/sbin/bongostock-certbot-deploy
sudo install -m 644 deploy/bongostock-certbot-renew.service /etc/systemd/system/bongostock-certbot-renew.service
sudo install -m 644 deploy/bongostock-certbot-renew.timer /etc/systemd/system/bongostock-certbot-renew.timer
sudo systemctl daemon-reload
sudo systemctl enable --now bongostock-certbot-renew.timer
sudo systemctl list-timers bongostock-certbot-renew.timer --all
```

手动演练续期流程：

```bash
sudo systemctl start bongostock-certbot-renew.service
sudo systemctl status bongostock-certbot-renew.service --no-pager
sudo journalctl -u bongostock-certbot-renew.service -n 50 --no-pager
```

timer 每天检查四次；只有证书真正续期成功时，deploy hook 才 reload Nginx。证书更新不会改变客户端 URL、Token 或代码。

## 9. 客户端接入

在 BongoStock「设置 → 连接」中填写服务地址和分配给自己的 token。

```text
服务地址：https://<PUBLIC_IP_OR_DOMAIN>
Bearer Token：管理员为当前用户分配的 token
超时：8000 ms
```

「测试连接」请求 `/v1/capabilities`。正式客户端将 token 保存在本机系统凭据库中。

## 10. 日常更新

先确认目标分支包含需要的接口，备份环境文件和用户数据。下面以跟踪 `main` 的正式部署为例。更新在用的目录时，依赖、构建或测试失败就停止，不要继续重启服务：

```bash
set -e
cd /opt/bongostock-gateway
sudo git fetch origin
sudo git pull --ff-only origin main
sudo corepack pnpm install --frozen-lockfile
sudo corepack pnpm typecheck
sudo corepack pnpm test
sudo corepack pnpm build
sudo node --test test/shared-preview.test.mjs
sudo chown -R root:root /opt/bongostock-gateway
sudo chmod -R a+rX /opt/bongostock-gateway
sudo systemctl restart bongostock-gateway
sudo systemctl status bongostock-gateway --no-pager
curl --fail http://127.0.0.1:8787/healthz
```

更新不应覆盖 `/etc/bongostock-gateway.env`、Nginx 站点或证书目录。服务重启后重新验证能力、盯盘摘要和视频登录状态。B 站登录凭据可保留，但 `revision` 会改变，客户端需要重新获取当前会话。

### 客户端升级检查

从 BongoStock 1.4.1 升至 1.5.0 时，先更新网关，保留原有 token、账号映射及状态目录。用目标客户端实际连接的地址和对应账号验证下列功能。预览环境测试通过不能代替正式环境验收。

| 项目 | 检查方法 |
| --- | --- |
| 要闻、快讯与个股资讯 | 确认 `newsFeed.sections` 包含 `headlines` 和 `wire`，`security` 和 `article` 为 `true`，再按第 6 节检查列表。旧版 `news.enabled` 只影响妙想检索。 |
| 手动分析 | 检查 `/v1/capabilities` 中的 `analysis.manual` 为 `true`。用 [`facts` 请求](../API.md#post-v1analysis)检查数据和返回的 `manual` 字段，不会触发模型调用。`analysis.ai` 为 `false` 时仍可读取数据；为 `true` 仅表示已配置密钥。 |
| 盯盘提醒 | 读取 `GET /v1/watchlist/monitor?brief=1`，核对星标数量和已读位置。响应应包含 `signal`，暂无可提醒事件时为 `null`。旧客户端仍能读取 `seq` 和 `latest`，但可能对同一段波动重复提醒。 |
| 视频详情 | 用有效的 BV 号请求 `GET /v1/bili/info?bvid=…`，核对标题和简介。共享账号预览会转发此请求，正式网关也必须提供该接口。 |

自选和盯盘数据无需在两个环境之间复制。个股分析报告按证券和分析类型在同一进程内共享，进程重启后缓存清空。读取数据不会补发付费请求。

## 11. 用户管理

### 多用户 token

主用户使用 `BONGOSTOCK_TOKEN`。为其他人分配访问权限时，用 `openssl rand -hex 32` 为每人生成一个 token。在 `/etc/bongostock-gateway.env` 中添加一行 JSON 映射，下面两个值需分别换成生成的 token。

```dotenv
BONGOSTOCK_USER_TOKENS='{"alice":"<alice 的随机 token>","bob":"<bob 的随机 token>"}'
```

用户 ID 使用小写字母、数字、短横线或下划线，以字母或数字开头，最长 64 字符。`owner` 留给主用户。每个 token 至少 16 个字符，且各不相同。修改后重启 `bongostock-gateway.service`。轮换时保留 ID 并替换对应 token，原用户的数据会保留。删除该 ID 可撤销访问，磁盘上的数据会保留。为新用户创建新的 ID，以免把已有数据分给别人。

主用户的数据位于配置指定的路径。其他用户的文件分别放在各原文件所在目录的 `users/<id>/` 下，沿用原文件名。例如默认配置下，Alice 的自选保存在 `/var/lib/bongostock-gateway/users/alice/watchlist.json`。

### 数据备份与恢复

默认目录为 `/var/lib/bongostock-gateway/`。主用户使用下列文件，附加用户在各文件所在目录的 `users/<id>/` 下保存同名文件。

| 默认文件 | 内容 | 备份注意事项 |
| --- | --- | --- |
| `watchlist.json` | 分组、证券、名称和同步时间 | 自选的当前状态。 |
| `watchlist.backup.json` | 最近 10 份成功写入后的自选快照 | Web 或 API 回滚只恢复自选，并重新核对仍属自选的星标。 |
| `watchlist.json.monitor.json` | 星标、目标价、规则、事件、已读位置与采样状态 | 文件名是完整自选路径加 `.monitor.json`。单独恢复自选不能找回已移除的规则。 |
| `bili-session.json` | 该用户的 B 站登录凭据 | 作为敏感文件处理。稍后再看、历史和收藏在 B 站，不属于网关自选快照。 |

做整机迁移时，保留账号 ID 和映射配置，覆盖前先备份目标机器。停止相关写入进程后复制状态目录和自定义路径，保留属主、权限及子目录。按原配置恢复后再启动服务，分别检查自选、盯盘摘要和登录状态。自定义数据目录还要同步修改 systemd 的 `ReadWritePaths`。

### 主用户 token 轮换

```bash
NEW_TOKEN="$(openssl rand -hex 32)"
sudo sed -i "s/^BONGOSTOCK_TOKEN=.*/BONGOSTOCK_TOKEN=${NEW_TOKEN}/" /etc/bongostock-gateway.env
sudo systemctl restart bongostock-gateway
unset NEW_TOKEN
```

轮换后，通过受信渠道取用新的主用户 token，在对应设备上更新连接配置。启用了共享账号预览时也要重启预览进程，使它重新加载正式账号配置。证书自动续期与 token 无关。

### 共享账号预览

这是可选的**主账号专用**服务。它不是多人测试环境：持有预览 token 就能通过预览服务修改主账号自选、回滚自选快照、切换 B 站账号、写入播放进度和稍后再看。若需要完全隔离的测试数据，另设独立用户或独立网关。

| 请求 | 处理位置 |
| --- | --- |
| 自选表、分组增删、自选快照与恢复 | 预览进程用主账号身份请求本机正式网关，由正式进程写入。 |
| `/v1/bili/*`、`/v1/feeds` 及其子路由、`/v1/media/*` | 转交正式网关，复用实时登录状态及会话版本。视频详情和稍后再看要求正式网关也具备对应路由。 |
| 星标证券及顺序 | 以正式主账号为准。预览端加星、取消星标直接修改正式名单，正式端的修改在预览端下次查询或采样时生效。 |
| 到价提醒、盯盘设置、异动记录和已读位置 | 预览进程独立保存到 `/var/lib/bongostock-preview/monitor.json`，不复制正式版的规则或记录。 |
| 行情、资讯、个股分析 | 预览进程按自己的代码和加载的环境配置请求上游。 |

首次启用共享星标前，核对两端名单，将需要保留的预览星标加到正式版。预览端不会把旧名单写回正式版。已设正式到价提醒的证券，请在正式版取消星标。取消星标或从最后一个普通分组移除证券后，两端都停止跟踪该证券，按原有规则移除对应的到价提醒，历史记录保留。

1. 正式网关正常运行后，在 `/opt/bongostock-preview` 单独安装依赖并构建预览代码。运行 `node --test test/shared-preview.test.mjs` 核对自选、星标和盯盘隔离行为，测试使用本地临时账号。
2. [预览服务模板](../deploy/bongostock-preview.service)先读取正式环境文件，再读取仅 root 可读的 `/etc/bongostock-preview.env`。后者只需设置 `BONGOSTOCK_PREVIEW_TOKEN`，至少 32 个字符且不得与任一正式 token 相同。不要在该文件中改写主用户 token 或主进程端口。
3. 将服务模板安装到 `/etc/systemd/system/` 后重新加载 systemd 并启动 `bongostock-preview`。进程使用独立状态目录，监听 `127.0.0.1:8788`，不直接读取正式网关的数据文件。
4. 在 HTTPS 的 `server` 块内引入[预览反向代理配置](../deploy/bongostock-preview.conf)，检查 Nginx 配置后重载。以 `/preview/healthz` 和带预览 token 的 `/preview/v1/capabilities` 验证路由，再对照两端的自选与登录状态。客户端服务地址在正式根地址后添加 `/preview`。
5. 停用预览时移除对应的代理入口、停用预览服务并撤销预览 token。停用服务不会撤销已写入主账号或 B 站的操作。

## 12. 运维检查与排错

```bash
systemctl is-active bongostock-gateway nginx bongostock-certbot-renew.timer
systemctl is-enabled bongostock-gateway bongostock-certbot-renew.timer
sudo journalctl -u bongostock-gateway -n 100 --no-pager
sudo journalctl -u nginx -n 100 --no-pager
sudo nginx -t
sudo ss -ltnp
curl --fail http://127.0.0.1:8787/healthz
curl --fail https://<PUBLIC_IP_OR_DOMAIN>/healthz
```

常见问题：

- `401`：客户端 Token 与服务端不一致；
- `429`：超过 `BONGOSTOCK_RATE_LIMIT_PER_MINUTE`；
- `403` / `409`：B 站接口先核对登录状态和 `revision`；自选同步遇到 `409` 时先重新读取云端状态；
- `422`：检查自选分组限制或稍后再看列表是否已满；
- `501`：检查服务配置和所部署版本是否提供相应能力；
- `502`：检查 Node 进程、对应上游和反向代理；共享预览的视频请求还依赖正式进程；
- 证书错误：检查公网 IP/域名、80/443 防火墙、证书路径和续期 timer；
- `8787` 对公网可达：立刻关闭云防火墙规则，并确认 `BONGOSTOCK_HOST=127.0.0.1`。

网关日志按设计只记录方法、路径、状态码和耗时，不记录请求正文或 Authorization。HTTPS 能保护客户端到网关的传输，但网关及上游数据源仍能看到所请求的证券代码。
