# Observability

The API and worker send traces and logs over OTLP to a self-hosted OpenObserve on the production VPS.
Metrics are off. Setup lives in `src/tracing.ts`, which is the first import of `main.ts`.

## Querying

The local helper `~/.local/bin/telemetry-query.sh <traces|logs> [hours] [max rows] < query.sql` (not tracked in this repo) runs SQL over SSH and prints
one JSON object per row. It needs a `gamenode-vps-br` host in your SSH config. The stream is always `"default"`. Span `duration` is in microseconds;
`span_kind` is `'2'` for incoming requests, `'3'` for outgoing calls (SQL, Redis, HTTP), `'4'` for job
enqueue and `'5'` for job processing. Columns only exist once a row has used them.
UI access is configured in Coolify.

Slowest endpoints:

```sql
SELECT operation_name, count(*) AS n, round(approx_percentile_cont(duration, 0.5) / 1000) AS p50_ms,
       round(approx_percentile_cont(duration, 0.95) / 1000) AS p95_ms, round(sum(duration) / 1000000) AS total_s,
       sum(CASE WHEN http_response_status_code >= '500' THEN 1 ELSE 0 END) AS errors
FROM "default" WHERE span_kind = '2' GROUP BY operation_name HAVING count(*) >= 20 ORDER BY p95_ms DESC
```

Where one endpoint spends its time (use a short window, it joins spans):

```sql
WITH r AS (SELECT trace_id FROM "default" WHERE span_kind = '2' AND operation_name = 'GET /v1/playtime/ttb/:gameId')
SELECT s.operation_name, s.server_address, substr(s.db_query_text, 1, 200) AS query, count(*) AS n,
       count(*) / count(DISTINCT s.trace_id) AS per_request, round(avg(s.duration) / 1000, 1) AS avg_ms
FROM "default" s JOIN r ON s.trace_id = r.trace_id WHERE s.span_kind = '3'
GROUP BY s.operation_name, s.server_address, substr(s.db_query_text, 1, 200) ORDER BY sum(s.duration) DESC
```

Repeated queries inside one handler or job run (N+1). Group by the parent span, not only the trace: every run of a
repeating job (notification relay, statistics projection) shares the trace of the call that scheduled it.

```sql
SELECT trace_id, reference_parent_span_id, substr(db_query_text, 1, 200) AS query, count(*) AS n,
       round(sum(duration) / 1000) AS total_ms
FROM "default" WHERE db_query_text IS NOT NULL
GROUP BY trace_id, reference_parent_span_id, substr(db_query_text, 1, 200) HAVING count(*) >= 10 ORDER BY n DESC
```

Background jobs (a failed job has a `job failed` event with the reason; its `span_status` stays `UNSET`):

```sql
SELECT operation_name, count(*) AS n, round(approx_percentile_cont(duration, 0.95) / 1000) AS p95_ms,
       sum(CASE WHEN events LIKE '%job failed%' THEN 1 ELSE 0 END) AS failed
FROM "default" WHERE span_kind = '5' GROUP BY operation_name ORDER BY p95_ms DESC
```

One whole trace: `SELECT * FROM "default" WHERE trace_id = '...' ORDER BY start_time`, on both `traces` and `logs`.

## OpenObserve

Runs as its own Coolify service, `openobserve`, from `docker/openobserve/docker-compose.yml`. Coolify keeps
its own copy, so apply changes to both. UI access, credentials and the `OPENOBSERVE_*` values are managed in
Coolify. Dashboards live in OpenObserve itself; keep their definitions out of this repository, which is public.

## Enabling

Set these on each API replica and the worker in Coolify, then redeploy:

| Variable | Value |
|---|---|
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `http://openobserve:5080/api/default`. Also the on/off switch for `src/tracing.ts` (empty = telemetry off). The `_TRACES_ENDPOINT`/`_LOGS_ENDPOINT` variants override it and need the full path (`.../v1/traces`, `.../v1/logs`). |
| `OTEL_EXPORTER_OTLP_HEADERS` | `Authorization=Basic%20<base64 of email:passcode>`, with `=` written as `%3D`. Use the passcode from `GET /api/default/passcode`: it can only write. |
| `OTEL_METRICS_EXPORTER` | `none` |
| `OTEL_SERVICE_NAME` | `game-node-server` for the API, `game-node-worker` for the worker |
| `OTEL_SDK_DISABLED` | `false` |

Local dev and tests leave the endpoint unset, so the SDK and BullMQ telemetry stay off.

## What is collected

- **Traces:** incoming HTTP (Express + Nest handlers, with the exception on failed handlers),
  BullMQ enqueue/processing, MySQL queries, Redis calls, outgoing HTTP/fetch. `/v1/health` is ignored.
  BullMQ uses its [official telemetry adapter](https://docs.bullmq.io/guide/telemetry/getting-started)
  in the shared Nest configuration, so every registered queue and worker participates. Trace context
  and sampling decisions travel with jobs, connecting requests to background processing and its
  MySQL/HTTP calls. Runs of a repeating job all join the trace that scheduled it.
  Job failures appear as `job failed` events on processing spans.
- **Bun:** the production runtime needs two workarounds in `src/tracing.ts`. `https` has to load before `http`,
  or incoming requests get no span; and native `fetch` (used by psn-api, Better Auth and Stripe) is wrapped by
  hand, because it does not emit the events the OTel instrumentation reads. `src/tracing.spec.ts` covers both.
- **MySQL:** query duration, database/server identity, and query text with literals masked;
  covers TypeORM and Better Auth's `mysql2/promise` pool. Bound values are not interpolated into
  captured query text, and result rows are not collected. SQL comments carrying trace context are
  left off, so queries sent to MySQL are unchanged.
- **Redis:** the `redis` client requires a parent span. `ioredis` (used by BullMQ and TypeORM's
  cache) is excluded by default: queue/job spans already describe the work, and tracing every Lua
  command adds volume and serialization overhead. If explicitly enabled, only command names are
  captured, with a parent span required; command arguments and job payloads are not serialized.
- **Logs:** every pino log line, tagged with `trace_id`/`span_id`. Still written to stdout too.
  `Authorization`, `Cookie` and session-setting response headers are redacted in `app.module.ts`.
- **Metrics:** off. Remove `OTEL_METRICS_EXPORTER=none` only with a backend that accepts OTLP metrics.

To trace a user report: search logs around the reported time (level `error`, user or route),
open the `trace_id` to see the full request.

## Performance knobs

All standard OpenTelemetry env vars; set them in Coolify, no code change needed.

| Variable | Effect |
|---|---|
| `OTEL_TRACES_SAMPLER_ARG` | With `OTEL_TRACES_SAMPLER=parentbased_traceidratio`, fraction of root traces kept, from `0` to `1`. Production uses `1` (100%). Parent decisions are preserved across jobs. Without both variables the SDK samples everything. |
| `OTEL_NODE_ENABLED_INSTRUMENTATIONS` | Override the auto-instrumentation allowlist in `src/tracing.ts`, e.g. drop `mysql2` or `runtime-node`, or add `ioredis` temporarily. BullMQ's native telemetry is separate from this list. |
| `OTEL_BSP_MAX_QUEUE_SIZE` / `OTEL_BSP_MAX_EXPORT_BATCH_SIZE` | Bound buffered spans/export batches (SDK defaults `2048` / `512`). Exports are batched; when the queue fills, spans are dropped rather than blocking jobs. |
| `OTEL_METRIC_EXPORT_INTERVAL` | Metric export period in ms (default `60000`). |
| `OTEL_LOGS_EXPORTER=none` / `OTEL_METRICS_EXPORTER=none` | Turn off a signal. |
| `OTEL_SDK_DISABLED=true` | Turn everything off without removing the endpoint. |
| `OTEL_LOG_LEVEL=debug` | Print SDK diagnostics, for when nothing shows up in OpenObserve. |

Sampling only drops traces. Logs (with their `trace_id`) and HTTP metrics are independent,
so errors stay findable in logs even when their traces were not sampled. Keeping only failed
requests/jobs needs tail sampling in an OTel Collector. Sampling reduces recording/export work,
but instrumentation and SQL masking still have some cost, especially in query-heavy imports.

## Retention

14 days (`ZO_COMPACT_DATA_RETENTION_DAYS`).

## Limits

MySQL data here means client query traces, not server metrics such as slow-query logs, lock
waits, or buffer-pool utilization; those need separate MySQL monitoring. SQL masking is the
instrumentation's built-in literal masker; SQL comments and driver error messages can still contain sensitive data.
URLs are stored with their query string, so one-use codes and email-link tokens do end up in spans and logs.
BullMQ's native spans can include job return values and failure messages; avoid returning secrets.
`bullmq-otel` is pinned to `1.3.0` to support the existing BullMQ 5 version without upgrading the queue engine.
