# Kubernetes probes / Kubernetes 探针

Use `/livez` for startup and liveness. The route responds when the process can
serve HTTP and does not look up facilitator capabilities. Use `/readyz` to
decide whether the Pod should receive traffic. It checks that the facilitator
advertises the configured Kite network and scheme and returns 503 in maintenance
mode or when that dependency is unavailable.

启动和存活探针使用 `/livez`，该端点确认进程能处理 HTTP 请求。就绪探针使用
`/readyz`，该端点检查 Facilitator 是否支持配置的 Kite 网络与协议，维护模式或依赖不可用时返回 503。

Add these settings to your Deployment's `spec.template.spec` and existing gateway
container. Set the probe port to match `PORT`. The facilitator SDK deadline applies
to each request, so allow enough readiness time for your deployment's capability
lookup and any SDK backoff.

将以下配置加入 Deployment 的 `spec.template.spec` 和已有网关容器，确保探针端口与 `PORT` 一致。
Facilitator SDK 的超时按请求计算，应为能力查询及重试退避留出足够的就绪时间。

```yaml
terminationGracePeriodSeconds: 20
containers:
  - name: gateway
    ports:
      - name: http
        containerPort: 8080
    env:
      - name: PORT
        value: "8080"
      - name: FACILITATOR_TIMEOUT_MS
        value: "2000"
      - name: SHUTDOWN_TIMEOUT_MS
        value: "10000"
    startupProbe:
      httpGet:
        path: /livez
        port: http
      periodSeconds: 2
      failureThreshold: 15
    livenessProbe:
      httpGet:
        path: /livez
        port: http
      periodSeconds: 10
      timeoutSeconds: 2
    readinessProbe:
      httpGet:
        path: /readyz
        port: http
      periodSeconds: 5
      timeoutSeconds: 5
```

The termination grace period covers the gateway's shutdown deadline with time
left for the container to exit. If your deployment uses a `preStop` hook, include
its execution time in that budget as well.

终止宽限期应覆盖网关关闭超时和进程退出耗时。若使用 `preStop` 钩子，也要计入钩子的运行时间。

In a test deployment, compare the two endpoints during normal operation and
again with `MAINTENANCE_MODE=true`. During maintenance, `/livez` still returns
200 and `/readyz` returns 503 `maintenance_mode`.

在测试部署中分别观察正常状态与 `MAINTENANCE_MODE=true` 时的结果。
维护期间 `/livez` 仍返回 200，`/readyz` 返回 503 `maintenance_mode`。

See the [Kubernetes probe configuration guide](https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/) for probe thresholds and timing.
