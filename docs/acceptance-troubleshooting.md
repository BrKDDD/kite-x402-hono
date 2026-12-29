# Acceptance troubleshooting / 验收排查

These commands run synthetic local fixtures, not production wallets or chain transactions.
这些命令只运行本地模拟，不操作生产钱包或链上交易。

## Reproduce / 重现

From a clean checkout with Bun installed / 在安装 Bun 的干净检出目录：

```sh
npm ci
npm run build
bun dist/acceptance-report.js --json > acceptance-summary.json
bun dist/acceptance-report.js > acceptance-summary.md
```

Each command performs a fresh run. Exit 0 means all assertions passed; 1 means failure.
每条命令重新执行验收，退出 0 才代表通过。JSON 的 schemaVersion 2 要求 21 项检查（含 3 项 POST 诊断）；旧 18 项输入会报告缺项失败。

## Locate / 定位

| Reason           | Meaning / 含义                           | Action / 操作                                                                   |
| ---------------- | ---------------------------------------- | ------------------------------------------------------------------------------- |
| passed           | Known check passed / 已知检查通过        | No action / 无需处理                                                            |
| missing          | Expected check absent / 缺少检查项       | Rebuild and verify runner versions / 重新构建并核对版本                         |
| duplicate        | Repeated check name / 重复检查名         | Check aggregation and runner compatibility / 核对汇总及版本                     |
| invalid_result   | Result is not a boolean / 结果不是布尔值 | Inspect report structure; never coerce strings / 核对结构，不把字符串强转为通过 |
| assertion_failed | Check explicitly failed / 断言失败       | Run the corresponding detailed suite / 运行对应详细验收                         |

```sh
bun dist/local-acceptance.js --json
bun dist/delivery-acceptance.js --json
```

Diagnostics failures: check local loopback binding permissions, Bun compatibility and
configuration/challenge schema changes. Fixed fixtures ignore merchant environment variables;
changing a real PAY_TO or sending funds cannot repair this simulation.
诊断失败先检查本机端口权限、Bun 版本与配置/挑战结构；模拟忽略商户环境，修改真实收款地址或充值不能修复它。

Delivery/retry failures: compare reported statuses and call order with the named scenario.
A 402 or 503 can be expected in a negative case; inspect `ok`, not status alone.
Retry checks explicitly enable an in-memory nonce guard. Do not automatically retry real
payments after refused or uncertain settlement.
交付/重试失败需核对场景的状态与顺序。负向场景的 402/503 是预期结果，以 ok 为准；不要盲目重付真实交易。

If every row passes but a suite fails, inspect its overall result, scope, array completeness,
cleanup and diagnostic payment counts. A cleanup or execution failure can fail the suite
without changing an earlier successful row.
若所有行通过但套件失败，检查总体结果、scope、数组完整性、清理及诊断支付计数；早先通过的行不能覆盖执行/清理失败。

## Compare archived runs / 比较归档结果

For a single CI run, open `reports/installed-acceptance-comparison.json` in the `test-and-package-evidence` artifact. The baseline is the source build and the current result comes from the installed tarball. Check `current.ok` and look for `regressed` in `checks`. The comparison runs even after a failed package assertion if both summaries are readable.

排查同一次 CI 的打包差异时，打开 `test-and-package-evidence` 中的 `reports/installed-acceptance-comparison.json`。基准是源码构建结果，当前结果来自实际安装的压缩包。先看 `current.ok`，再在 `checks` 中查找 `regressed`。即使安装包验收断言失败，只要两份摘要可读，仍会生成比较报告。

Download the `test-and-package-evidence` artifact from each CI run. Save the two copies of `reports/acceptance-summary.json` as `baseline.json` and `current.json`. This is the same summary used to check the installed package. A failed assertion can still produce a summary. If either suite report was unreadable, inspect the CI logs.

从两次 CI 运行分别下载 `test-and-package-evidence`，将其中的 `reports/acceptance-summary.json` 分别另存为 `baseline.json` 和 `current.json`。安装包验收也使用这份摘要。断言失败时仍可生成摘要。若套件报告无法读取，请查看 CI 日志。

From the repository root with dependencies installed, capture a baseline before editing, then rebuild and capture the current run. Skip this step if you have two schema 2 summaries.
在已安装依赖的仓库根目录，改动前保存基准，改动后重新构建并保存当前结果。已有两份 schema 2 摘要时可直接比较。

```sh
npm run build
bun dist/acceptance-report.js --json > baseline.json

# After editing / 完成改动后
npm run build
bun dist/acceptance-report.js --json > current.json
```

Compare the saved files without rerunning the suites. Put the baseline first to avoid reversing regressions and recoveries.
比较只读取归档。基准在前，避免把回归和恢复互换。

```sh
bun dist/acceptance-compare.js baseline.json current.json
```

Use `-` for one input from standard input in either comparison or `--from-reports`.
Address a file literally named `-` as `./-`.
比较摘要或通过 `--from-reports` 汇总时，可用 `-` 从标准输入读取其中一份报告。若文件名就是 `-`，请使用 `./-`。

```sh
bun dist/acceptance-compare.js baseline.json - --json < current.json
bun dist/acceptance-report.js --from-reports - delivery.json --json < local.json
```

Example with two passing runs / 两次模拟验收均通过的示例

```text
Acceptance comparison
Baseline overall: PASS
Current overall: PASS
Overall change: PASS -> PASS (UNCHANGED)

Suites
diagnostics: PASS -> PASS (UNCHANGED)
delivery: PASS -> PASS (UNCHANGED)

Checks: unchanged 21
```

For CI, use `--silent` to keep npm banners out of JSON. The comparison is written even on exit 2.
CI 中用 `--silent` 去掉 npm 提示。退出码为 2 时也会写入比较结果。

```sh
npm run --silent acceptance:compare -- baseline.json current.json --json --fail-on-regression > comparison.json
```

To block a release whenever the current summary fails, use the following command. It exits 2 even if the same payment check failed in both runs. Combine both flags to enforce either condition.
若发布前要求当前验收通过，可用以下命令。即使两次都在同一项支付检查上失败，也会退出 2。两个选项可以同时使用，任一条件触发即退出 2。

```sh
npm run acceptance:compare -- baseline.json current.json --require-current-pass
```

Use `--fail-on-removed` to catch a missing check even when both runs pass.
Renaming a check or moving it to another suite counts as a removal and an addition.
Adding checks alone does not trigger this rule. Combine the flags as needed.

若要防止新版遗漏检查，可加上 `--fail-on-removed`。检查改名或移到其他套件会同时显示为移除和新增。
单纯新增检查不会触发这条规则。以下命令要求当前验收通过并保留基准中的所有检查。

```sh
npm run acceptance:compare -- baseline.json current.json --require-current-pass --fail-on-removed
```

| Exit / 退出码 | Meaning / 含义                                                                                                                                                 |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0             | Comparison completed without triggering the selected rule. 比较完成，未触发所选规则。                                                                          |
| 1             | Check arguments, paths and input format. 检查参数、路径及摘要格式。                                                                                            |
| 2             | With `--fail-on-regression`, the overall result, a suite or a matched check went from PASS to FAIL. 启用该选项后，总体、任一套件或同组同名检查从通过变为失败。 |
| 2             | With `--require-current-pass`, `current.ok` is false. 启用此选项时，当前报告总结果为失败。                                                                     |
| 2             | With `--fail-on-removed`, a baseline check is absent from its original suite. 启用此选项时，基准中的检查从原套件消失。                                         |

By default a regression exits 0. Read `current.ok` in `comparison.json` for the current verdict. If `unpaid_challenge_matches` fails twice, even the regression rule can exit 0. Look for `reason_changed` if the cause changed or `recovered` if the check now passes.

默认模式发现回归仍退出 0。查看 `comparison.json` 的 `current.ok` 判断当前验收是否通过。例如，支付挑战检查 `unpaid_challenge_matches` 连续失败时，即使启用回归规则也可能退出 0。失败原因改变时查看 `reason_changed`，恢复通过时查看 `recovered`。

To regenerate the comparison from a downloaded CI artifact, run this from a built checkout. Both input files are in the artifact's `reports/` directory.
要用下载的 CI 产物重算比较结果，在已构建的仓库中运行下面的命令。两份输入都在产物的 `reports/` 目录中。

```sh
bun dist/acceptance-compare.js \
  /path/to/artifact/reports/acceptance-summary.json \
  /path/to/artifact/reports/installed-acceptance-summary.json \
  --json
```

## Share / 分享

Share the sanitized summary, source commit and CI URL separately. Review detailed outputs
before sharing; never attach .env, keys, payment signatures or full request logs. Reports
are assertions, not authenticated execution proof, release confirmation or chain receipts.
分享脱敏摘要，并另附源码提交和 CI 链接；不要附环境文件、私钥、签名或完整请求日志。摘要不是交易凭证或发布证明。
