# Diagnostics and acceptance handoff / 诊断与验收交接

## Reproduce from source / 从源码复现

Use Node 22 and Bun 1.4.2, the versions exercised by CI. Start in this repository:
使用 CI 验证的 Node 22 和 Bun 1.4.2，在仓库目录运行：

```sh
npm ci
npm run check
npm run test:coverage
npm run format:check
npm audit --omit=dev --audit-level=high
bun dist/acceptance-report.js --json > acceptance-summary.json
bun dist/acceptance-report.js > acceptance-summary.md
```

Both summary commands run fresh simulations. Check each exit code; a saved file
alone does not imply success. The summary must have `ok: true` and 21 passing
checks and `schemaVersion: 2`. Preserve the exact source commit (`git rev-parse HEAD`) separately.
两次摘要命令各自重新验收；文件存在不代表成功，需检查退出码、ok 和 21 项检查，并另存源码提交 SHA。

To reproduce the summary for a particular CI run, download the
`test-and-package-evidence` artifact and pass its two detailed reports to the
built CLI. Both formats then describe the same captured assertions, including
any failures.
要复核某次 CI 验收，下载该次产物并读取以下两份报告，可得到同一组断言的 Markdown 或 JSON 摘要。

```sh
bun dist/acceptance-report.js --from-reports reports/local-acceptance.json reports/delivery-acceptance.json
bun dist/acceptance-report.js --from-reports reports/local-acceptance.json reports/delivery-acceptance.json --json
```

Either saved JSON file may begin with a UTF-8 BOM.
两份 UTF-8 JSON 报告均可带文件头 BOM。

## What each command establishes / 每条命令证明什么

| Command                                                                           | Evidence / 证据                                                      | Boundary / 边界                                                            |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `bun dist/cli.js --check-config --json`                                           | Validates supplied merchant configuration offline / 离线校验商户配置 | Does not contact services / 不验证连通性                                   |
| `--probe-service ORIGIN --network testnet --json`                                 | Reads health/readiness/discovery / 读取诊断端点                      | Operator-controlled target; no payment / 仅操作者目标，不付款              |
| `--check-challenge URL --network testnet --amount ATOMIC --pay-to ADDRESS --json` | Compares an unpaid GET offer to independent policy / 核对未付款报价  | Atomic amount, not decimal price; no signature / 整数最小单位，不签名      |
| `bun dist/local-acceptance.js --json`                                             | Thirteen local diagnostic assertions / 十三项本地诊断断言            | Fixed synthetic config; zero payment operations / 固定模拟配置，零支付调用 |
| `bun dist/delivery-acceptance.js --json`                                          | Five delivery cases and three retries / 五项交付及三项重试           | Fake signature and settlement stub / 模拟签名与结算                        |
| `bun dist/acceptance-report.js`                                                   | Sanitized Markdown summary / 脱敏摘要                                | Assertions, not signed execution proof / 不是签名执行证明                  |

The second and third rows are options to `bun dist/cli.js`. Replace placeholders
with independently confirmed operator values; do not infer policy from untrusted offers.
第二、三行是 CLI 参数；占位值必须独立确认，不从不可信报价抄取预期策略。

## Check prices during a rollout / 滚动更新时核对价格

For a local testnet gateway, run the probe with price consistency enabled.
对本地测试网网关执行以下命令，核对各诊断接口报告的价格。

```sh
bun dist/cli.js --probe-service http://127.0.0.1:8080 --network testnet --check-price-consistency --json
```

Read `checks` by path. First confirm that `/.well-known/x402` passed. The probe compares each supplied health or readiness price with the discovery amount in atomic units. A mismatch can produce `invalid_response` even with HTTP 200. A missing optional price skips that comparison.

按路径查看 `checks`，先确认 `/.well-known/x402` 通过。探测器将健康和就绪接口提供的价格换算为最小单位，再与服务发现接口的金额比较。即使 HTTP 状态为 200，金额不一致也可能导致 `invalid_response`。接口省略可选价格时会跳过该项价格比较。

## Retry and failure limits / 重试与失败边界

The delivery runner explicitly installs an in-memory nonce guard. Cached success
replays must not re-deliver or re-settle. An upstream failure may recover before
settlement; a refused settlement consumes the tested nonce and blocks its reuse.
This does not establish distributed durability, restart recovery or safe blind
retries after uncertain real settlement. No chain transaction is performed.
交付验收显式启用内存 nonce guard，不证明跨实例、重启或不确定真实结算后的自动重付安全。

Use [the troubleshooting guide](acceptance-troubleshooting.md) for missing,
duplicate, invalid-result or failed assertions. Inspect detailed scenario `ok`
values: expected 402/503 responses are part of negative tests.
失败定位见排查指南；负向场景中的 402/503 可以是预期结果。

## Package handoff / 安装包交付

From the checked and built repository root, inspect the package contents and
install the exact tarball in an empty consumer directory. Run the packaged
executable to verify which version the consumer installed.
从已完成检查与构建的仓库根目录检查打包内容，将本次生成的压缩包安装到空目录，并用安装后的命令核对版本。

```sh
npm pack --dry-run
root="$PWD"
archive="$PWD/$(npm pack --silent)"
consumer="$(mktemp -d)"
npm --prefix "$consumer" install "$archive"
(
  cd "$consumer"
  ./node_modules/.bin/kite-x402-hono --version
  ./node_modules/.bin/kite-x402-hono --help
  cp "$root/.github/scripts/check-packed-consumer.mts" .
  "$root/node_modules/.bin/tsc" --noEmit --strict --noUncheckedIndexedAccess \
    --exactOptionalPropertyTypes --skipLibCheck --module NodeNext --target ES2022 check-packed-consumer.mts
  bun check-packed-consumer.mts
  bun node_modules/kite-x402-hono/dist/acceptance-report.js --json
)
```

The TypeScript example resolves imports from the installed package. It checks
one microdollar on both Kite networks and sums latency counts including overflow.
It runs locally without a wallet or RPC connection.
这个 TypeScript 示例从安装包导入公开接口，核对两个 Kite 网络上百万分之一美元的原子金额，
并汇总包含溢出桶的延迟计数。整个过程在本地运行，无需钱包或 RPC 连接。

The local version comes from the checkout's `package.json`. Use the
`test-and-package-evidence` artifact to compare the source and installed results
from one CI run. Follow [CONTRIBUTING](../CONTRIBUTING.md) and confirm the registry
version and integrity when publishing a release.
本地包版本取自当前检出目录的 `package.json`。同一次 CI 的 `test-and-package-evidence` 可用于对比源码和安装包的结果。正式发布后按贡献指南核对注册表版本与完整性。

### Consumer dependency audit / 安装端依赖审计

The repository's npm overrides only apply at the project root. Compare the default
installation above with a temporary application using the repository overrides.
The script leaves the original installation unchanged and runs simulated acceptance
in the temporary application. Use an npm registry with audit support.

npm 只应用根项目的依赖覆盖配置。以下命令保留上面的默认安装，另建临时应用验证仓库的覆盖配置并运行模拟验收。
请使用支持依赖审计的 npm 注册表。

```sh
(
  cd "$consumer"
  node "$root/.github/scripts/check-packed-audit.mjs" "$archive" "$root/consumer-audit.json"
)
```

CI archives `reports/consumer-audit.json`. A high or critical finding in the
configured application fails CI. A finding at either severity in the default
installation sets `plainReleaseBlocked` and emits a warning. Hold publication
while that flag is true, even if the configured application passes.

CI 将结果存入 `reports/consumer-audit.json`。配置覆盖后仍有高危或严重告警会使 CI 失败。
默认安装出现这两类告警时，脚本会发出警告并将 `plainReleaseBlocked` 设为真。此时应暂停发布，即使配置覆盖的应用通过了验证。

## Contribution provenance / 贡献归属

Original diagnostic work and community maintenance are recorded separately.
The original development sequence is:
原创开发与社区维护分开记录，原创开发顺序如下：

| Date       | Original PR                                               | Deliverable / 交付                               |
| ---------- | --------------------------------------------------------- | ------------------------------------------------ |
| 2026-11-18 | [#76](https://github.com/BrKDDD/kite-x402-hono/pull/76)   | Offline configuration preflight / 离线配置预检   |
| 2026-11-19 | [#88](https://github.com/BrKDDD/kite-x402-hono/pull/88)   | Service probes / 服务探测                        |
| 2026-11-20 | [#98](https://github.com/BrKDDD/kite-x402-hono/pull/98)   | Unpaid challenge checker / 挑战检查              |
| 2026-11-21 | [#105](https://github.com/BrKDDD/kite-x402-hono/pull/105) | Cancellation and deadlines / 取消与超时          |
| 2026-11-22 | [#114](https://github.com/BrKDDD/kite-x402-hono/pull/114) | Local acceptance / 本地验收                      |
| 2026-11-23 | [#130](https://github.com/BrKDDD/kite-x402-hono/pull/130) | Simulated delivery / 模拟交付                    |
| 2026-11-24 | [#150](https://github.com/BrKDDD/kite-x402-hono/pull/150) | Retry acceptance / 重试验收                      |
| 2026-11-25 | [#160](https://github.com/BrKDDD/kite-x402-hono/pull/160) | Shareable evidence / 可分享报告                  |
| 2026-11-26 | [#164](https://github.com/BrKDDD/kite-x402-hono/pull/164) | Failure diagnosis / 失败定位                     |
| 2026-11-27 | This handoff / 本交接指南                                 | Reproduction and stage delivery / 复现与阶段交付 |

Day 10 is documentation and validation, not a new payment capability. These are
AI-assisted contributions; the maintainer remains responsible for understanding
and reviewing them. Eligibility is determined by the program organizers.
第十天是文档与核验，不是新增支付功能；AI 辅助贡献仍由维护者理解和审核，活动有效性由组织者认定。

## POST acceptance / POST 验收

The local runner now includes a POST-only loopback route. Three checks require a
matching 402 offer, rejection of an incorrect amount, and exactly two requests
with the original UTF-8 JSON and content type, without credentials or payment headers.
These are library-over-HTTP checks; CLI file handling is covered separately by
subprocess tests. No raw payload enters the summary. All diagnostic payment counts
must remain zero. Schema 2 requires 21 checks; old 18-check inputs fail with missing
POST checks. Consumers pinned to schema 1 must explicitly update their expectations.
本地验收新增 POST 专用回环路由：检查正确报价、错误金额拒绝及两次请求的正文/头部保真。
这是库接口的 HTTP 验收；CLI 文件输入由独立子进程测试覆盖。报告不保留正文，诊断支付调用须为零。
版本 2 要求 21 项检查，旧 18 项数据会因缺少 POST 检查失败；固定版本 1 的消费者需要显式升级。
