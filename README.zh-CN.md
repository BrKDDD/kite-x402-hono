# Kite x402 Hono

[![CI](https://github.com/BrKDDD/kite-x402-hono/actions/workflows/ci.yml/badge.svg)](https://github.com/BrKDDD/kite-x402-hono/actions/workflows/ci.yml)

English: [README.md](README.md)

这是一个基于 Bun 和 Hono 的 HTTP 付费 API 反向代理模板，使用 x402 协议在 Kite
网络上按请求收费。它补充了 [Kite 官方 Express 和 Go 模板](https://github.com/gokite-ai/kite-x402-services)，
复用相同的环境变量和 `/v1/*` 路由约定，并使用官方 `@x402/hono` 中间件处理支付。

这是独立的社区项目，采用 Apache-2.0 许可证。上游来源和署名见 `NOTICE`。

## 快速开始

需要 Bun 1.3 或更高版本。npm 构建工具需要 Node.js 22 或更高版本；CI 使用 Bun 1.4.2。

```sh
git clone https://github.com/BrKDDD/kite-x402-hono.git
cd kite-x402-hono
npm ci
cp .env.example .env
# 将 .env 中的 PAY_TO 替换为你自己的收款地址。
bun run example
```

示例默认监听本机回环地址的 8081 端口。如果端口已占用，可运行
`EXAMPLE_UPSTREAM_PORT=8082 bun run example`，再把 `.env` 的 `UPSTREAM_URL`
设为 `http://127.0.0.1:8082`。也可设 `EXAMPLE_UPSTREAM_PORT=0` 让系统分配端口，
然后把示例输出的 URL 填入 `UPSTREAM_URL`。
运行 `bun run example --help` 可查看端口设置。向示例的回环地址发送 `GET /healthz` 可检查示例服务是否可用。
向本地示例服务发送 `GET /fail` 或 `POST /fail` 可模拟 503 响应。
向本地示例的 `/rate-limited` 发送 GET 或 POST，每次都会收到带 `Retry-After: 5` 的 429 响应。
通过 `curl -N http://127.0.0.1:8081/events` 访问示例端口，可查看包含两条 UTF-8 事件的有限事件流，用来核对内容类型和响应正文。

在另一个终端启动代理：

```sh
bun run start
curl -i http://localhost:8080/healthz
curl -i http://localhost:8080/readyz
curl -i http://localhost:8080/.well-known/x402
curl -i http://localhost:8080/stats
curl -i 'http://localhost:8080/v1/echo?message=hello'
```

`/healthz` 直接返回 200，携带 `Cache-Control: no-store`，避免 HTTP 缓存复用之前的存活结果。该请求无需访问 facilitator。`/.well-known/x402` 暴露免付费的协议与定价元数据（Kite 网络、代币合约与精度、原子价格与收款地址），供自主 AI Agent 自动发现。`/readyz` 会实际调用
facilitator 的 `/supported` 接口，只有当前配置的 Kite 网络、x402 v2 和 exact 模式均被支持时才返回
200；它会一次性快照能力列表与每个声明条目的字段，使校验和匹配共享同一次观测，且不保证上游就绪或实际结算成功。`/stats` 返回运行指标（运行秒数、当前并发占用率、请求总量、挑战数与成功数），携带 `Cache-Control: no-store` 且无需访问 facilitator。`/v1/echo` 在 facilitator 可访问并支持
所选网络时，未付款请求会返回带有 x402 v2 `PAYMENT-REQUIRED` 的 402。如果 facilitator
不可用，会返回 503；未完成付款验证前，代理不会调用上游。

`/stats` 中的 `capacity.active` 表示当前占用并发名额的 `/v1/*` 请求数。`capacity.peak_active` 保存此应用实例启动以来的最高值，方便在流量高峰过后对照 `capacity.limit`。因名额已满被拒绝的请求计入 `traffic.busy`。

示例是本地 echo API，不是已部署的服务，也不构成真实付费调用凭证。Bun 会自动读取
`.env`；库函数 `loadConfig()` 只读取传入的环境对象。

## 安装 npm 包

```sh
npm install kite-x402-hono
bunx kite-x402-hono --help
# 配置 PAY_TO 和 UPSTREAM_URL 后启动。
bunx kite-x402-hono
```

公开版本及安装信息：[kite-x402-hono](https://www.npmjs.com/package/kite-x402-hono)。

支持 `--version` 的版本可通过 `bunx kite-x402-hono --version` 查看安装包的版本号，
无需启动代理。

也可以作为库使用：

```ts
import { createApp, loadConfig } from "kite-x402-hono";

const config = loadConfig();
const app = createApp(config);
Bun.serve({ port: config.port, fetch: app.fetch });
```

`createApp(config, { facilitator, fetchUpstream })` 支持依赖注入，便于测试。生产服务
不要使用模拟 facilitator。

## 配置项

| 变量                      | 默认值                               | 说明                                                         |
| ------------------------- | ------------------------------------ | ------------------------------------------------------------ |
| `PAY_TO`                  | 必填                                 | 非零 EVM 收款地址                                            |
| `UPSTREAM_URL`            | 必填                                 | 固定的 HTTP(S) origin，不得包含路径、凭据或查询参数          |
| `KITE_NETWORK`            | `mainnet`                            | `mainnet` 或 `testnet`                                       |
| `PRICE_USD`               | `0.001`                              | 正小数，最多 6 位小数，可带 `$` 前缀                         |
| `FACILITATOR_URL`         | `https://facilitator.pieverse.io/v2` | 保留 `/v2` 后缀                                              |
| `UPSTREAM_AUTH_HEADER`    | `Authorization`                      | 发给上游的认证头名称                                         |
| `UPSTREAM_AUTH_VALUE`     | 空                                   | 服务端上游凭据，会覆盖买方提供的同名值                       |
| `SERVICE_DESCRIPTION`     | Kite paid API description            | 写入付款挑战的服务说明                                       |
| `PORT`                    | `8080`                               | 代理监听端口                                                 |
| `UPSTREAM_TIMEOUT_MS`     | `10000`                              | 请求体读取、上游响应头和响应体的超时时间                     |
| `MAX_BODY_BYTES`          | `1048576`                            | 请求和响应大小限制，最大 16 MiB                              |
| `MAX_CONCURRENT_REQUESTS` | `64`                                 | `/v1/*` 路径的并发准入上限（1 至 10000）                     |
| `FACILITATOR_TIMEOUT_MS`  | `90000`                              | 请求 facilitator 的网络超时毫秒数（1 至 300000）             |
| `CORS_ORIGIN`             | 未配置                               | 允许的跨域来源（`*` 或 HTTP(S) origin），支持浏览器          |
| `SHUTDOWN_TIMEOUT_MS`     | `10000`                              | 接收 SIGINT/SIGTERM 信号时排空在途请求的毫秒数（1 至 60000） |

| `MAINTENANCE_MODE` | `false` | 维护排空开关（`true` 或 `1`）；`/readyz` 与 `/v1/*` 返回 503 与 Retry-After |

使用 `LOG_FORMAT=dev` 时，可设置任意非空的 [`NO_COLOR`](https://no-color.org/) 值
（例如 `NO_COLOR=1`）去掉访问日志的 ANSI 颜色；JSON 日志不受影响。

除本地开发外，上游和 facilitator 必须使用 HTTPS。示例 `.env` 明确选择 testnet，
但兼容性默认值仍是 mainnet。本代理不需要钱包私钥。

`UPSTREAM_TIMEOUT_MS` 同样约束等待上游响应头：即使注入的 transport 忽略 abort signal，
网关也会超时后返回 `504 {"error":"upstream_timeout_or_abort"}`。已中止的付费请求不会调用
transport；网关返回后迟到的响应体会被尽力取消，迟到的拒绝会被观察并忽略。超时不代表
上游没有产生副作用。若调用方在上游响应可用的同一 JavaScript turn 内中止，代理在转发
无响应体的成功响应前仍会检查已观察到的中止并返回 `504`。

| 网络   | CAIP-2        | 代币   | 精度 | EIP-712 域                         |
| ------ | ------------- | ------ | ---- | ---------------------------------- |
| 主网   | `eip155:2366` | USDC.e | 6    | `Bridged USDC (Kite AI)`，版本 `2` |
| 测试网 | `eip155:2368` | pieUSD | 18   | `pieUSD`，版本 `1`                 |

代币地址固定在 `src/networks.ts`，来源是 Kite 官方模板 revision
`893a27509648b660bbba626b0da59619a94f04ab`。金额换算使用整数运算，包含测试网的 18 位精度。

## 支付与代理流程

1. 没有付款或付款无效：返回 402，不调用上游。
2. 付款验证成功：去掉 `/v1` 前缀，保留查询参数、方法和请求体，注入配置的上游凭据，调用固定 origin。
3. 上游返回 2xx 或条件请求 304：缓存有大小上限的响应，然后请求 facilitator 结算。
4. 结算成功：返回上游响应和 `PAYMENT-RESPONSE`。
5. 上游返回 4xx/5xx、超时、请求或响应超限、连接失败：不结算。
6. 结算拒绝：返回 SDK 的失败响应，不泄露受保护数据。

兼容性和安全行为：

- `/v1/echo` 会映射到上游 `/echo`；`/v1/v1/forecast` 会映射到上游 `/v1/forecast`。
- `/v1/*` 下的所有 HTTP 方法都需要付款；上游必须支持对应方法。
- 本模板拒绝上游重定向并返回 502，不结算，避免凭据被带到其他主机。请直接配置最终上游 origin。条件请求的 304 Not Modified 不属于重定向，会正常转发，客户端的 If-None-Match / If-Modified-Since 仍然有效。
- 会删除支付头、客户端认证头、Cookie、代理头和 hop-by-hop 头；上游返回的认证头和 Cookie 也会被删除。
- 响应会被缓存，因此本模板不支持流式响应、SSE、WebSocket 和无限大小下载。
- 有效 `Content-Length` 已超过 `MAX_BODY_BYTES` 的请求会在 facilitator 验证前被拒绝；
  流式、分块或错误声明长度的请求仍会在代理读取时执行大小限制。
- `HEAD` 响应没有可测量的缓冲正文，因此会保留上游有效的 `Content-Length`，
  但 204/205 响应以及网关会移除其 `Content-Encoding` 的响应除外；其他响应长度以实际缓冲正文为准。
- 上游动作发生在结算之前。非幂等 POST 在结算失败时不会回滚；需要 exactly-once 行为时，上游必须自行提供幂等机制。
- facilitator 超时可能无法确定链上结算结果；错误响应不等于确定没有扣款，重试前应先核对。
- `/healthz` 只表示进程存活，不代表上游或 facilitator 已就绪。可用 `/readyz` 检查 facilitator 是否可达且支持所配置的网络。
- 每个响应都带 `X-Request-ID` 头。调用方传入自己的 `x-request-id`（仅限字母、数字、`.`、`_`、`~`、`-`，最长 128 字符）会被原样回显并透传上游，使 agent、wrapper 与上游日志可用同一 ID 关联；不安全的值会被替换为新 UUID。

活跃 nonce 租约随请求生命周期保留，不再由 `inFlightTtlMs` 到期回收。中间件通过拥有者绑定的租约释放或提交，旧请求无法修改替换租约。若结算前提交租约失败（例如本地时钟为非有限值），请求会释放该租约以便重试，而不会让 nonce 永久停留在在途状态。预留 nonce 前，中间件只读取一次 facilitator 的验证结果快照（包括 `isValid` 与已验证的 payer）以及授权载荷和 authorization 字段，避免有状态 getter 为已验证的付款登记不同的身份或 nonce，或让 SDK 放行中间件已拒绝的付款。超出安全数值范围或到期时间相加会丢失整数精度的时钟观测，会在修改 nonce guard 状态前被拒绝，避免极大的有限时钟把已消费期限舍入到当前时间戳。已消费记录仍为进程内、有限保留时间；持久化与多实例协调需要应用提供。

## 验证

### 已支付请求的幂等重试

同时发送 `Idempotency-Key`（1–128 个字母、数字、`_`、`.`、`:`、`~` 或 `-`）与
`PAYMENT-SIGNATURE`，可缓存结算成功的 2xx 响应。重试必须携带相同的幂等键、原始支付凭证、
HTTP 方法、完整 URL（包含查询参数）、请求体字节与透传上游的请求头；每次的 `X-Request-ID`
可以不同。完全匹配时返回缓存结果及支付回执，附带 `Idempotent-Replayed: true`，
不会再次验证、请求上游或结算；注入 `PaymentNonceReplayGuard` 后也支持这种重试。

仅凭幂等键无法读取付费结果，缺少付款或付款无效仍返回 402。不同支付凭证的缓存彼此隔离。
相同凭证与幂等键对应的请求内容发生变化，或原请求仍在执行时，返回
`409 {"error":"idempotency_conflict"}`。缓存索引对凭证和服务配置进行哈希，
不以原始签名作为键；注入共享缓存时，不同服务配置也彼此隔离。

默认缓存保存在内存中，已完成响应的有效期为 10 分钟，上限为 1000 条记录和 32 MiB 响应体，
容量不足可能提前淘汰。只有结算成功的响应才会进入缓存。进程重启、淘汰、过期、上游失败、
结算失败或结果不明时，无法保证 exactly-once；仍需上游幂等支持，扣款不明时先核对再重试。
此行为修正了此前允许不携带原始支付凭证、仅凭幂等键读取缓存结果的逻辑。

### 并发准入限制（0.2.0 新增）

`MAX_CONCURRENT_REQUESTS` 默认 64，接受 1 至 10000 的整数。每个 `createApp()` 实例
独立限制 `/v1/*` 的在途请求数，从 facilitator 初始化、付款验证、上游处理一直覆盖到结算完成。
达到上限后立即返回 `503 {"error":"service_busy"}`，附带 `Retry-After: 1` 和
`Cache-Control: no-store`，不验证付款、不调用上游，也不排队保存请求。
完成或失败都会释放名额；健康检查和无关路由不占用名额，未付款请求会占用名额。

这不是跨实例限流、付款防重放或幂等机制。应根据上游能力和响应大小调整上限，多个副本分别计数，
恶意流量仍应通过入口限流控制。不能把所有 503 都当成可安全重试：只有本代理的
`service_busy` 表示付款前拒绝；结算错误仍需先核对结果。

防火墙规则支持 IPv4、IPv6 和 CIDR，两侧均处理压缩 IPv6 与 IPv4 映射地址。非法规则在配置阶段报错；启用过滤时非法客户端地址被拒绝，阻止规则优先于允许规则。客户端身份必须是原始字符串：非字符串值（包括包装字符串、数组以及带 `trim` 方法的对象）会被视为非法身份而不会抛出异常，导出的规则匹配函数对非字符串客户端或规则输入返回 `false`。

### Facilitator 超时（0.3.0 新增）

`FACILITATOR_TIMEOUT_MS` 默认 90000 毫秒，允许 1 至 300000 的整数。
使用官方 SDK 的 HTTP 取消机制，对 `/supported`、`/verify`、`/settle` 的每次请求
限制等待时间，覆盖响应头和响应体。它独立于上游 API 的 `UPSTREAM_TIMEOUT_MS`，
不是整个付费请求的总时限；SDK 对 `/supported` 的 429 响应可能退避重试。
自行注入的 facilitator 需要自行实现超时及取消策略。

初始化超时返回 503 `facilitator_unavailable`；付款验证及结算超时返回 SDK 的 502。
验证超时不会调用上游或结算。结算超时不返回受保护内容，但上游已经执行，链上可能已经扣款。
不自动重试验证和结算；结果不明时先核对再重试。请求结束后释放并发名额，健康检查保持可用。
超时设得过短会增加结算结果不明的情况，应按实际部署选择。

### 数据流清理（0.3.1 修复）

拒绝超大请求/响应、拒绝上游重定向或取消读取时，会发起数据流取消，
但不会等待生产者完成清理。清理卡住或报错不会占住并发名额，也不会覆盖原始错误。
读取器在成功和失败时均释放锁，正常响应内容保持不变。
清理属于尽力执行：自定义流生产者仍须管理底层资源。
此改动不会取消或撤销付款结算，也不增加付款重试。

### 跨域资源共享 (CORS) 支持（0.3.2 新增）

配置 `CORS_ORIGIN` 为 `*` 或指定 origin（例如 `https://agent.kite.ai`）可支持 Web 浏览器、dApp 及 AI Agent 前端调用付费 API：

- 预检 `OPTIONS` 请求返回 `204 No Content` 及对应的 `Access-Control-Allow-*` 头部，无需先触发付费。
- 付费挑战 `402 Payment Required` 与正常响应均通过 `Access-Control-Expose-Headers` 暴露 `Payment-Required`、`Payment-Response`、`Retry-After`，方便浏览器端 `fetch` 读取付款挑战及结算回执。
- 结算拒绝和 facilitator 错误响应也保留 CORS 头部，使允许的浏览器客户端可以读取实际错误及失败回执（如有）。
- 未配置 `CORS_ORIGIN` 时（默认），不注册 CORS 中间件，保持零额外开销与向下兼容。

### 优雅停机 (Graceful Shutdown)（0.3.3 新增）

在接收到 `SIGINT` 或 `SIGTERM` 信号时（如容器重启、停止或部署滚动更新），CLI 服务器会通过 `server.stop(false)` 立即停止接收新的入站连接，并等待当前正在执行的付费请求、上游代理及结算流程平滑完成。如果正在进行的请求在 `SHUTDOWN_TIMEOUT_MS`（默认 10000 毫秒）内仍未完成，服务将强制关闭未完成连接并退出，防止挂起部署。

### 存活探针与耗时追踪 (Liveness Probe & Response Timing)（0.3.3 新增）

[Kubernetes 探针配置](docs/kubernetes-probes.md) 给出了网关的启动、存活和就绪探针示例。

- `GET /livez`: 标准 Kubernetes 存活探针，立即返回 `200 {"ok":true,"status":"alive"}` 及 `Cache-Control: no-store`。该探针无需任何网络 I/O，完全独立于 facilitator 可用性，可有效防止容器编排平台在 facilitator 瞬时波动时误杀容器。
- `X-Response-Time`: 在所有入站响应中添加毫秒级处理耗时头部（如 `12.45ms`），并通过 CORS `Access-Control-Expose-Headers` 暴露给前端 dApp 与监控系统，便于准确区分网络传输、上游响应与链上结算各阶段延迟。

### 安全响应头与结构化 404（0.3.3 新增）

- 所有响应均自动携带基础 HTTP 安全头部（`X-Content-Type-Options: nosniff`、`X-Frame-Options: SAMEORIGIN`、`X-XSS-Protection: 0`、`Referrer-Policy: no-referrer`），防御 MIME 嗅探、点击劫持与跨站脚本威胁。
- 未匹配路由统一返回结构化 JSON 响应 `404 {"error":"not_found"}`，并附加 `Cache-Control: no-store` 头部，取代默认纯文本报错。

### 检查命令

```sh
npm run typecheck
bun test --coverage
npm run build
npm audit --omit=dev --audit-level=high
npm pack
```

测试使用真实的 x402 Hono 中间件。确定性的模拟 facilitator 提供验证和结算结果；另有 HTTP
集成测试通过本地 `/v2/supported`、`/v2/verify`、`/v2/settle` 端点运行真实 HTTP 请求代理。
测试 fixture 不是有效签名，也不是真实链上付款证明。CI 会执行测试、构建、依赖审计、打包和
安装包验证，并保存覆盖率及 JUnit 报告。

如需真实付费验收，请部署公开 HTTPS origin，替换 `PAY_TO`，使用 Kite Passport 测试网
pieUSD 会话，并保存真实响应和交易哈希。主网交易不是本地开发所必需的。

## 发布与贡献

贡献流程见 [CONTRIBUTING.md](CONTRIBUTING.md)，活动范围和证据清单见 [docs/week-1.md](docs/week-1.md)。
AI 工具参与了开发；BrK 审核并负责此贡献。项目自己的 Wrapper、配置校验、代理逻辑、测试和
打包工作与上游 x402 SDK 功能已明确区分。

就绪探针每次访问 facilitator，部署时请设置合理探测间隔；它不保证上游健康或真实结算成功。
请求 ID 是调用方可控的关联标签，不能用作身份凭证或付款去重键。生成的 UUID 只标记代理响应；非法调用方 ID 不会透传上游。
仅同时携带 Origin 和 Access-Control-Request-Method 的 OPTIONS 属于免费预检，其他 OPTIONS 仍需付款。
代理会过滤上游的 CORS 响应头，保持自身来源策略；CORS 不是服务器端鉴权。跨域响应也暴露 X-Request-ID。

客户端 IP 默认取连接地址（`TRUST_PROXY_HEADERS=false`），转发头不会改变直连客户端的身份。仅在入口代理替换转发头时启用 `TRUST_PROXY_HEADERS=true`，建议同时配置 `TRUSTED_PROXY_CIDRS`（逗号分隔的 IP/CIDR）；此时从连接端向前解析代理链，到第一个非可信节点停止。未配置可信列表的兼容模式依赖隔离的入口。缺失或非法转发头回退连接地址；日志、防火墙和限流共用此身份。每次解析只读取一次观测到的连接地址，并以同一份校验结果进行信任判断和返回身份，getter 备份的 env 无法向校验、防火墙、限流或访问日志呈现不同地址。

配置了非空 `TRUSTED_PROXY_CIDRS` 列表，但 `TRUST_PROXY_HEADERS` 关闭或未设置时，离线 `--check-config` 会提示该列表被忽略。仅填写列表不会启用转发头信任。此警告不改变启动策略、不自动启用转发头，也不会使合法配置预检失败；启用前仍须核对入口代理的信任边界。

### 社区组件审查

下一版本包含的可选组件、安全修正与使用边界见[PR 审查报告](docs/pr-review-2026-11-04.md)。这些工具需要显式接入，不会自动启用动态定价、付款验证缓存、Webhook、会话、分布式限流或响应压缩。默认使用连接 IP；部署在反向代理后时需显式配置可信代理。

PR #52–#61 的审查结果与使用约定见 [11 月审查记录](docs/pr-review-2026-11-06.md)。新增工具需要显式接入应用。

可选的 `WebhookDispatcher.dispatch()` 在准备或发送通知时遇到异常，只读取一次 `Error` 的消息。无法检查异常或没有可用消息时，返回 `{ success: false, error: "Failed to dispatch webhook" }`。通知失败不能证明结算失败，也不能作为再次付款的依据。

可选的 `verifyHmacSignature(payload, secret, signatureHex, timestampHeader?, maxToleranceMs?)` 要求参数为格式良好的字符串。非字符串或格式错误的 UTF-16 负载、密钥、签名十六进制值与时间戳头会返回原有的固定无效结果，不再抛出异常，也不会让编码为相同 UTF-8 字节的不同字符串互相通过验证。格式良好的 Unicode 输入、签名字节与时间戳/签名规则保持不变。

可选的 `TrafficShaper` 在排队时间达到 `queueTimeoutMs` 时拒绝执行该任务，即使定时器回调延迟也会在出队时检查。超时仅适用于等待执行名额的阶段，设为 `0` 可禁用。
通过 `schedule(task, priority, signal)` 的第三个参数传入 `AbortSignal`，取消等待中的任务并释放队列名额。已经开始执行的任务自行处理取消。

可选组件 `PrometheusMetricsExporter` 的 `incPaymentSettled` 方法要求成功和失败结算均传入非负 `bigint` 金额。金额无效时，方法会在更新任何指标前抛出异常。

可选的限流工具（`AdaptiveRateLimiter`、`TokenBucketRateLimiter`、`createRateLimiterMiddleware()` 和 `adaptiveRateLimiter()`）在创建时对每个支持的配置属性只读取一次，校验并安装同一份值。有状态 getter 无法在校验后替换已验证的容量、补充速率、清理间隔、窗口限制或键提取函数；首个值无效时会在读取后续选项前失败。
可选的 `LatencyHistogram` 会拒绝使累计延迟总和变为非有限数的样本，且不改变已有计数、分桶或平均值；有限的总和仍正常接受。

可选的 `ResponseCacheStore` 在构造时对 `defaultTtlSeconds` 和 `maxEntries` 各只读取一次，校验并安装同一份值；默认 TTL 换算为毫秒后溢出会在构造时被拒绝。有状态 getter 无法通过校验后替换已安装的缓存限制。

可选的 `EdgeRateThrottler.isAllowed()` 只接受包含非空白字符的原始字符串客户端标识。非字符串、null、undefined、空字符串和纯空白字符串会在读取时钟或访问后端前被拒绝，避免不同值经字符串拼接共用同一个后端计数键。

可选的 `shouldCompress(contentLength, mimeType)` 只接受不小于 1024 字节的有限数值长度和字符串媒体类型。`NaN`、`Infinity`、`undefined`、数字字符串及非字符串 MIME 值等非有限或非数值输入返回 `false`，不会错误允许压缩或抛出异常；合法阈值与媒体类型匹配保持不变。该函数只是判断辅助函数，不会在默认代理中启用压缩。

### 可选的结构化错误处理器

通过 `app.onError(structuredErrorLogger({ sink: console.error }))` 显式注册；不要使用 `app.use`，因为 Hono 会先处理路由异常。该工具从包根目录导出，注册会替换原有异常处理器，所有捕获异常统一返回 500（包括抛出的 HTTP 异常）；业务响应应正常返回，或另行组合异常策略。默认 `createApp()` 行为保持不变。

响应为 `{ error: "internal_error", requestId }`，禁止缓存。沿用经过校验的 `X-Request-ID`，缺失或非法时生成 UUID；不再新增 `X-Trace-ID`。服务端输出 JSON 日志，默认不记录原始异常消息。只有字面量 `includeStack: true` 才会在服务端日志中加入堆栈（日志可能因此包含敏感信息），且该选项在创建处理器时读取一次。外层自定义请求 ID 中间件应保留错误响应已有的 ID。

### 可选回执缓存与 CORS 白名单

`ReceiptMemoryCache` 提供毫秒 TTL 和 LRU 淘汰，读取及 has 查询都会更新访问顺序，输入输出均隔离复制。金额支持 uint256 范围的 bigint、十进制整数字符串或安全整数。它只保存调用者已经验证的回执，不提供支付验证、持久化防重放或自动跨链隔离；不同链和资产应使用独立实例或明确隔离的键。索引查询和对账可使用已有 ReceiptStore、SettlementReconciler。

`ReceiptStore.saveReceipt` 要求 `txHash`、`requestId`、`payerAddress`、`recipientAddress` 和 `network` 均为非空原始字符串；其他运行时类型（包括空值、包装字符串和对象）会在清理、覆盖或容量淘汰前被拒绝，不会改变已有归档或累计量，也不会保留调用方对象引用。这些标识也不能带有首尾空白，纯空白值同样会被拒绝：交易键和付款人索引只折叠大小写，带空白的 `txHash` 重放此前会被当作另一笔回执再次归档并重复计入 `getPayerVolume`，带空白的 `payerAddress` 则会把同一付款人的回执和累计量拆到两个索引项。含内部空格的标识保持不变。

`PaymentAuthCache` 仅接受原始字符串类型的缓存键、付款人地址和 scheme；非字符串输入会在修改缓存或读取时钟前被拒绝，`get()` 对字符串键返回独立的快照副本。

`SettlementReconciler.query()` 对 `payer`、`success` 和 `limit` 过滤字段各只读取一次，校验与过滤使用同一份观测值，避免有状态 getter 在校验后改变查询结果。

`SettlementReconciler.record()` 要求成功和失败回执的 `timestamp` 均为有限数值。时间戳无效时，在绑定网络、去重或淘汰记录之前抛出 `Invalid settlement timestamp`。使用 JavaScript `Date` 时，请先调用 `getTime()` 转为数值。

`SettlementReconciler.record()` 还要求 `txHash`、`payer`、`payTo` 和 `network` 为原始字符串。JavaScript 调用方传入数字、对象或包装 `String` 时，原先会在 `toLowerCase()`/`trim()` 处抛出 `TypeError`，或把非原始标识写入索引；现在会在网络绑定、去重或容量淘汰之前以校验 `Error` 拒绝。构造函数显式传入的 `network` 同样必须是非空且无首尾空白的原始字符串：非原始值、空字符串或未修剪的值会以 `Error("Invalid settlement network")` 拒绝，而不会在 `trim()` 处抛出 `TypeError`，包装 `String` 也不会被存成网络绑定。省略 `network` 时仍由第一条被接受的回执完成绑定。`txHash` 为 `null` 或缺失时仍沿用原有的 “Missing transaction hash” 提示。`getByTxHash()` 和 `getByPayer()` 对非字符串查询返回未命中；`query()` 会拒绝非字符串（`null` 除外）的 `payer` 过滤条件，而不是静默返回全部保留回执。此外，`record()` 对 `null` 或非对象回执以 `Error("Invalid settlement receipt")` 拒绝，而不是抛出 `TypeError`；提供的 `errorReason` 若不是原始字符串，则以 `Error("Invalid settlement error reason")` 拒绝，且该字段只读取一次。`query()` 对数组、`null` 或非对象过滤条件以 `Error("Invalid settlement query")` 拒绝；提供的 `success` 过滤值若不是布尔值（如 `"true"`、`1`、`null` 或包装 `Boolean`），则以 `Error("Invalid query success filter")` 拒绝，而不是静默返回空结果。此外，`record()` 会拒绝带有首尾空白的 `txHash`、`payer` 和 `payTo`，规则与 `network` 一致：去重和付款人索引只做大小写折叠，带空白的同一交易原先会被当作另一笔结算重复计入 `totalSettledAmount`，带空白的付款人则会拆分同一付款人的记录并虚增 `uniquePayersCount`。仅含空白的 `txHash` 以 `Error("Invalid transaction hash in settlement receipt")` 拒绝，空或缺失的 `txHash` 仍提示 “Missing transaction hash”；空字符串的 `payer` 和 `payTo` 仍被接受。

`corsAllowlistValidator({ allowedDomains, credentials: false })` 需要显式接入并替换其他 CORS 中间件。字符串匹配完整 HTTP(S) origin，正则必须匹配整个 origin；凭证需要显式开启。仅合法浏览器预检返回 204，拒绝的预检返回 403，普通 OPTIONS 继续进入支付处理。支持 Payment-Signature、Idempotency-Key 并暴露支付响应头。CORS 不提供身份认证。两项工具均不会由 createApp 自动启用。构造时要求 `allowedDomains` 为完整 origin 字符串或真实 `RegExp` 实例组成的数组；非法选项形状及其他条目（包括 `null`、包装 `String` 和类正则普通对象）会以固定校验 `Error` 拒绝，而不是抛出原始 `TypeError`、`SyntaxError` 或被强制转换。

### 离线配置预检

启动网关前执行 `bun src/cli.ts --check-config`（Bun 自动读取本地 `.env`）。构建后可用 `bun dist/cli.js --check-config --json` 输出机器可读报告。安装包含此功能的新版本后，可使用 `bunx kite-x402-hono --check-config`。配置通过退出码为 0，配置错误为 1。CI 可加上 `--fail-on-warning`，在配置有效但有警告时返回 2。报告中的 `ok` 仍表示配置能否通过启动校验。

`--json` 需与诊断命令一起使用。单独使用时，CLI 向标准输出写入 JSON 格式的用法错误，
退出码为 1，不会启动网关。

预检复用 `loadConfig` 的启动校验规则，一次报告多个字段错误。输出仅包含字段名、固定修复提示和 Kite 网络、资产、最小单位价格，不打印密钥、原始 URL 或解析异常内容。未设置的可选字段保持启动默认值，布尔和日志设置沿用原有解释规则。修正错误后再次运行可查看完整摘要和部署警告。代码调用可导入 `checkConfig(env)`、`formatConfigPreflight(report)`。

维护模式下，`/healthz` 仍返回 200，可用于存活探测。`/readyz` 和 `/v1/*` 返回 503，并附带 `Retry-After: 60` 和 `Cache-Control: no-store`。负载均衡器可用 `/readyz` 决定是否继续分流请求。

当 `MAINTENANCE_MODE` 的值无法识别、启动后仍会接收请求时，离线预检会给出警告。使用 `true` 或 `1` 启用维护排空，使用 `false` 或 `0` 显式关闭。

如果 `UPSTREAM_AUTH_HEADER` 指定了自定义头，而 `UPSTREAM_AUTH_VALUE` 未设置或为空白，预检会提示网关将移除调用方的同名头，且不会补入服务端凭据。此配置仍可启动，使用 `--fail-on-warning` 时预检退出码为 2。默认的 `Authorization` 头不会单独触发这条警告。

`LOG_FORMAT` 或 `LOG_ENABLED` 设为不支持的值时，预检会提示启动时分别使用 JSON
格式或保持访问日志开启。这两条警告不会阻止启动，仅在使用 `--fail-on-warning` 时影响预检退出码。

这是离线配置检查，不监听端口、不访问上游或支付服务、不验证钱包所有权，也不执行付款。未知或拼错的环境变量名不在检查范围内。服务连通性和真实支付验收需要另行进行。

### 网关服务探测

`--network` 需配合 `--probe-service` 或 `--check-challenge` 使用，`--amount` 和 `--pay-to` 仅适用于 `--check-challenge`。参数用错模式时，CLI 在启动网关、执行离线预检或发起诊断 HTTP 请求前以状态码 1 退出。

启动网关后运行：

```sh
bun src/cli.ts --probe-service http://127.0.0.1:8080 --network testnet
bun dist/cli.js --probe-service http://127.0.0.1:8080 --network testnet --check-price-consistency --json
bun dist/cli.js --probe-service https://your-gateway.example --network mainnet --json
```

若要一次检查同一网络上的多个网关，请使用 `--probe-services-file gateways.txt --network testnet --json`。文件为 UTF-8 文本，每行一个源地址，忽略空行和以 `#` 开头的注释行。文件最大为 16384 字节，可包含 1 到 20 个网关。发送任何请求前会验证整个文件；无效或重复的源地址会终止命令。最多同时检查三个网关，结果按文件顺序输出，并包含验证后的源地址及行号。一个网关失败不会停止其他检查。支持 `--timeout-ms` 和 `--check-price-consistency`，所有网关通过时退出码才为 0。

在 `--check-config`、`--probe-service`、`--probe-services-file` 或 `--check-challenge` 后添加 `--output report.json`，可将诊断报告保存到新的 UTF-8 文件，而不输出到标准输出；结合 `--json` 可保存 JSON。不会覆盖已有文件、目录或符号链接，父目录必须已存在。诊断报告保存成功时保留原有退出码，保存失败时退出码为 1。

滚动更新时，可加 `--check-price-consistency`，或在库中设置 `checkPriceConsistency: true`。探测器会把健康和就绪接口提供的价格换算为代币最小单位，与服务发现接口的金额核对。价格格式无效或金额不一致时，对应接口报告 `invalid_response`，命令退出码为 1。该检查默认关闭，允许健康和就绪接口省略价格。

此功能发布到 npm 前请使用源码或构建后的命令。该客户端模式不需要 PAY_TO、UPSTREAM_URL；必须明确指定预期网络，支持主网/测试网、链 ID 和 CAIP-2，不可与 `--check-config` 同用。三个检查均通过退出码为 0；检查失败或参数非法为 1。

与通用 ReadinessProbe 的 HTTP 状态探测不同，该工具只请求同一网关的 `/healthz`、`/readyz`、`/.well-known/x402`，校验响应结构、预期 Kite 网络、代币地址/精度及基本支付发现字段。能区分维护模式、支付服务不可用、不支持目标网络，以及连接失败、超时、重定向、HTTP 错误和网络/资产/协议不匹配。发现信息遵循本网关的格式，不代表通用 x402 标准。

使用可选的 `ReadinessProbe` 类时，`check(true)` 会跳过缓存快照。即使另一调用方正在读取缓存，也可以发起强制刷新；刷新期间的并发调用共享同一次实际探测。

请求失败时，快照中的 `error` 仅使用固定诊断文本 `Probe request failed`，不会包含原始传输异常或 URL 详情。

三个 GET 并发执行，不发送凭证、不跟随重定向；每个接口默认 5 秒截止时间（含响应体），响应最多 64 KiB。就绪接口可能在网关自身支付服务超时前先被探测工具判为超时。命令行可用 `--timeout-ms` 设置 1–300000 毫秒的整数超时。库调用可向 `probeService({ origin, expectedNetwork, timeoutMs })` 传入 `timeoutMs`。即使注入的 fetch 忽略取消信号，调用方的等待时间仍受该截止时间限制。探测器会尝试取消迟到的响应体，底层 I/O 的终止和资源释放由传输实现负责。报告不保存原始响应体、URL、远端异常消息或密钥。仅 localhost 开发允许 HTTP，其他目标要求 HTTPS。

探测通过只说明诊断接口的报告符合预期，不调用付费接口，不证明上游可用、钱包所有权或真实支付成功，也不将价格和收款地址与商户策略比对。目标地址必须由操作人员控制，不应将任意 URL 探测暴露为公共接口。请求可能被网关记入日志，就绪检查会触发网关查询支付服务。

### 检查未付款的 402 支付挑战

指定由你控制的 GET 接口，以及独立确认的预期支付策略：

```sh
bun src/cli.ts --check-challenge http://127.0.0.1:8080/v1/echo --network testnet --amount 1000000000000000 --pay-to 0x1234567890123456789012345678901234567890 --json
```

`--amount` 是**精确的代币最小单位整数**，不是小数价格。测试网 0.001 pieUSD
对应 `1000000000000000`；主网 0.001 USDC.e 对应 `1000`。请替换为你的预期收款地址，
不要直接从不可信挑战中复制预期值。匹配成功退出码为 0，否则为 1。

库导出 `checkPaymentChallenge({ url, expectedNetwork, expectedAmount, expectedPayTo,
timeoutMs?, signal? })` 和 `formatPaymentChallenge(report)`。检查 HTTP 402、Base64 编码的
`PAYMENT-REQUIRED`、x402 v2/exact、固定的 Kite 代币、精确金额与收款地址，以及正整数支付超时。
逐项检查支付选项，任一完整匹配即通过；`matchedIndex` 指明匹配位置。没有匹配时，顶层
`code` 是首个选项的失败原因，全部结果见 `alternatives`。不验证扩展字段和资源描述，
通过不代表钱包能签名或 facilitator 能完成结算。

默认只发起一次不带凭证或支付签名的 GET，不跟随重定向。除本机 HTTP 外要求 HTTPS，
目标 URL 不得包含凭据或 fragment（包括末尾空的 `#` 分隔符）；
默认请求超时 5 秒，可通过 `--timeout-ms` 或库参数 `timeoutMs` 设置 1–300000 毫秒。编码后头部上限 64 KiB、选项上限 100，
无需读取响应体，报告不回显远端原文或 URL。目标 URL 不应包含秘密。此工具用于运维，
不要包装成对公众开放的任意 URL 探测服务。CLI 默认 GET，可显式选择 POST，不进行付款、上游交付或链上结算。

库调用可传入 `signal: controller.signal`（`AbortController` 的信号）取消检查。
已取消的信号不会发送请求；调用方取消返回 `cancelled`，截止时间到达返回 `timeout`，
先发生的中断生效，报告不包含取消原因。检查结束后移除监听器和定时器。
即使注入的 fetch 忽略取消信号，检查也会结束等待；迟到响应会丢弃并取消其响应体，
迟到拒绝也会被处理。工具无法强行停止不配合的实现内部工作，定时器也不能打断阻塞事件循环的同步代码。

### 可重复的本地模拟验收

在仓库运行 `npm run acceptance:local`（需要 Bun）。如需纯 JSON，先执行
`npm run build`，再运行 `bun dist/local-acceptance.js --json`。运行验收时，全部断言通过退出码才为 0。
安装包含本功能的 npm 包后，可运行
`bun node_modules/kite-x402-hono/dist/local-acceptance.js --json`。

本地验收、交付验收和验收摘要命令均支持 `--help`，显示用法并成功退出，不运行模拟。

验收使用明确的模拟测试网配置、随机分配端口的本机 HTTP 服务和注入的模拟 facilitator，
不读取商户环境变量，不需要钱包、私钥、余额或远程服务。串联配置预检、健康/就绪/发现探测、
未付款挑战检查；故意错误的配置、网络、金额和收款地址必须被拒绝才算通过。
任何验签、上游请求或结算调用都会使验收失败。正常或异常结束都会关闭服务，支持重复和并发运行，
报告不回显原始异常。

报告包含 `local-simulation-only` 范围声明、每项结果和支付调用计数。
它只证明本地诊断集成，**不证明真实支付、上游交付、支付服务连通性或链上结算**，没有远程目标选项。
CI 保存 `reports/local-acceptance.json`，并在安装打包文件后再次运行验收。

### 模拟支付交付验收

运行 `npm run acceptance:delivery`，或构建后运行
`bun dist/delivery-acceptance.js --json`。安装包含本功能的包后使用
`bun node_modules/kite-x402-hono/dist/delivery-acceptance.js --json`。

通过本机 HTTP 覆盖未付款、验签拒绝、交付成功、上游 503、结算拒绝五种场景。
各场景使用独立网关，检查状态码及验签 → 上游 → 结算的准确调用顺序。
成功时检查内容、no-store 和明确标记为模拟的收据；失败时不得泄露受保护内容，上游失败不得结算。
每个场景无论成功或失败都会关闭本机服务。

这是独立工具，不改变 `acceptance:local` 的零支付调用约定。使用无效签名样本及注入的模拟服务，
**不执行密码学验签、不连接远程服务、不发送链上交易**。报告范围为 `simulated-delivery-only`，
状态码和调用轨迹只属于模拟证据，不是钱包证明或交易凭证。不读取商户环境，不接受远程目标。
CI 归档 `reports/delivery-acceptance.json`，并运行安装包内工具；全部场景通过退出 0，否则退出 1。

交付验收现在显式启用内存 `PaymentNonceReplayGuard`，重试保持相同幂等键和模拟凭证。
报告的 `retries` 检查三项：成功 200 后复用相同收据且不再次交付/结算；上游 503 后恢复为 200，
只结算一次，再次重试命中缓存；结算拒绝后重复凭证返回 402，不再次交付。
`scenarios.events` 保留首次尝试轨迹，`retries.events` 为该场景累计轨迹，三项必须全部通过。
这些保证仅对应本次显式启用防重放和内存缓存的配置，不覆盖所有部署、进程重启或多实例。
结算拒绝或状态不确定时不应盲目重付；工具只测试确定性的模拟拒绝，不是自动重付客户端。

### 可分享的验收摘要

运行 `npm run acceptance:report` 输出 Markdown。保存纯报告时，先构建，再运行
`bun dist/acceptance-report.js > acceptance-summary.md`，或加 `--json` 保存 JSON。
安装包含本功能的包后，可执行 `node_modules/kite-x402-hono/dist/acceptance-report.js`。

工具运行两套本地验收，21 项固定检查必须全部通过；缺项、重复、非布尔值或失败均不会算通过。
版本 2 摘要为每个固定检查项读取一次结果，据此生成原因码和布尔判定。摘要省略地址、URL、签名、环境变量、响应原文和异常。
`--from-reports` 接受 UTF-8 编码的归档报告，文件开头可以带字节顺序标记（BOM）。

CI 归档 Markdown 摘要；成功退出 0，失败退出 1。

摘要只是模拟断言的汇总，不是签名证明、真实密码学验签、链上结算或 npm 发布凭证，
也不认证输入报告的真实性。重试检查仅针对显式启用内存 nonce guard 的配置。

可用 `npm run acceptance:compare -- baseline-summary.json current-summary.json`
比较两份已保存的 schema 2 摘要。默认输出简明的人类可读结果；添加 `--json`
可输出机器可读的前后报告、套件状态和逐项变化。退出码 0 表示比较完成。
请检查当前报告结果判断最新验收是否通过。输入无效或无法读取时退出码为 1。
加上 `--fail-on-removed` 后，若基准中的检查从原套件消失，即使两次验收均通过，
命令也会输出比较结果并以 2 退出。
人类可读输出会转义变更检查名中的换行分隔符与其他 C0/C1 控制字符，并将原有的反斜杠显示为两个反斜杠。
例如，字面量 `\n` 显示为 `\\n`，换行符显示为 `\n`。`--json` 保留原始名称。
比较前会对每份摘要、套件和检查字段只读取一次，因此带 getter 的报告对象不会出现变化分类与前后证据不一致。

[验收排查指南](docs/acceptance-troubleshooting.md)包含失败原因、生成归档的命令、比较示例和退出码。

See [Diagnostics and acceptance handoff / 诊断与验收交接](docs/diagnostics-handoff.md) for reproduction, package verification and contribution provenance.

### POST 报价检查（库接口）

调用 `checkPaymentChallenge` 时可传入 `method: "POST"` 和
`jsonBody: JSON.stringify({ prompt: "示例输入" })`；其余预期网络、金额和地址参数照常提供。
默认方法仍是 GET，只接受 GET/POST。jsonBody 是可选的已序列化 JSON 文本，最大 16,384 UTF-8
字节（含空白和引号），支持任意合法 JSON 值。非法 JSON、超长正文或 GET 携带正文均在发送前拒绝。
支持无正文 POST；有正文时保持原文并设置 application/json。不跟随重定向、不自动重试，
报告及固定校验错误不回显正文。不要把凭证放进 JSON。

POST 会真实发送请求；目标若未正确保护，未付款也可能产生副作用，因此仅用于操作者控制的接口。
本工具不签名、不付款。CLI 用法见下文。

### POST 报价检查（命令行）

```sh
bun src/cli.ts --check-challenge http://127.0.0.1:8080/v1/echo --network testnet --amount 1000000000000000 --pay-to 0x1234567890123456789012345678901234567890 --method POST --body-file ./request.json --json
```

在 request.json 中放入不含秘密的 JSON 测试数据。`--method` 只接受大写 GET/POST，
默认 GET；`--body-file` 必须显式配合 POST，文件必须是可读的普通 UTF-8 文件，
最大 16,384 字节（含空白）。相对路径基于当前目录，以 `--` 开头的文件名须加 `./`。
不支持 stdin 或命令行内嵌正文；省略文件即可发送无正文 POST。非法 JSON、无效 UTF-8、
文件不存在或过大均在 HTTP 请求前失败，错误不回显路径或正文。这两个参数仅用于挑战检查模式。
POST 会真实发送正文，只可用于自己控制的接口；支付保护配置错误时可能产生副作用。
不签名、不重试、不付款。功能仍属 Unreleased，须另行发布才会进入 npm 新版本。

### 可选的 RPC 熔断冷却

`RpcCircuitBreakerManager` 是可选的内存端点选择器，不发送 RPC 请求，也不改变 `createApp` 接线。
构造函数只接受由非空字符串组成的数组，字符串、类数组对象等可转换值会被拒绝，不会被拆成字符或属性当作端点。
同一端点的连续失败段内，回退的时间戳不能缩短从最新失败时刻起算的冷却；之后的前进失败会延长冷却。
恢复仍使用严格的 `now - lastFailureTime > cooldownPeriodMs` 边界。`recordSuccess` 或冷却恢复会结束失败段，
后续失败从自己的时间戳重新起算；其他端点状态相互独立。非有限时钟仍然无效。

### 幂等键类型校验

`IdempotencyCache.validateKey()` 只接受符合文档模式的原始字符串。数字、数组、包装字符串、对象或 Symbol
等非字符串值现在返回 `false`，不再被正则表达式隐式转换或抛出 `TypeError`。
空字符串、超长键和包含空白的键仍然无效；合法键的行为不变。该方法只校验本地键格式，不认证支付。

### CORS 允许列表形状校验

`isValidCorsOrigin(origin, allowedOrigins, credentials)` 要求 `allowedOrigins` 必须是数组。
单个字符串、`null`、`undefined`、`Set` 或带 `includes` 方法的对象等畸形策略现在返回 `false`，
不再通过 `String.prototype.includes` 做子串匹配（例如 `"https://kite.ai/"` 或 `"*"` 会错误放行来源），
也不再抛出原始 `TypeError`。合法精确来源数组、通配符以及携带凭证时的通配符限制保持不变。
该辅助函数不会自动安装到默认网关。
