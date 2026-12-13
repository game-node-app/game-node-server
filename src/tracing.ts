import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { BullMQOtel } from "bullmq-otel";

export let bullmqTelemetry: BullMQOtel | undefined;

/** Client spans for Bun's native fetch, which does not publish the undici events the OTel instrumentation reads. */
function traceBunFetch() {
    const original = globalThis.fetch;
    const tracer = trace.getTracer("bun-fetch");
    const traced = (...args: Parameters<typeof fetch>) => {
        const [input, init] = args;
        const request = input instanceof Request ? input : undefined;
        const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
        // Query strings are left out: OAuth and store calls carry tokens there.
        const url = URL.parse(request?.url ?? String(input));
        return tracer.startActiveSpan(
            method,
            {
                kind: SpanKind.CLIENT,
                attributes: {
                    "http.request.method": method,
                    "server.address": url?.hostname,
                    "url.path": url?.pathname,
                },
            },
            async (span) => {
                try {
                    const response = await original(...args);
                    span.setAttribute(
                        "http.response.status_code",
                        response.status,
                    );
                    if (response.status >= 400)
                        span.setStatus({ code: SpanStatusCode.ERROR });
                    return response;
                } catch (error) {
                    span.recordException(error as Error);
                    span.setStatus({ code: SpanStatusCode.ERROR });
                    throw error;
                } finally {
                    span.end();
                }
            },
        );
    };
    globalThis.fetch = Object.assign(traced, original);
}

/**
 * OpenTelemetry bootstrap (traces, metrics and pino logs over OTLP). Must be imported before anything else.
 * Opt-in: does nothing unless OTEL_EXPORTER_OTLP_ENDPOINT is set. Sampling and the rest are
 * standard OTEL_* env vars, see docs/observability.md.
 */
if (
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT &&
    process.env.OTEL_SDK_DISABLED?.toLowerCase() !== "true"
) {
    // Allowlist keeps per-request overhead low (no fs/dns/net spans); override via env.
    process.env.OTEL_NODE_ENABLED_INSTRUMENTATIONS ??=
        "http,express,nestjs-core,mysql2,redis,pino,runtime-node";

    const sdk = new NodeSDK({
        instrumentations: getNodeAutoInstrumentations({
            "@opentelemetry/instrumentation-http": {
                // Container healthcheck runs every 30s, its traces are noise.
                ignoreIncomingRequestHook: (req) =>
                    req.url?.startsWith("/v1/health") ?? false,
            },
            // Kept only for the route name on the request span; a span per middleware is noise.
            "@opentelemetry/instrumentation-express": {
                ignoreLayers: [/./],
            },
            "@opentelemetry/instrumentation-mysql2": {
                maskStatement: true,
            },
            // Opt-in only: BullMQ's Lua commands add large, redundant spans inside job traces.
            "@opentelemetry/instrumentation-ioredis": {
                requireParentSpan: true,
                dbStatementSerializer: (command) => command,
            },
            "@opentelemetry/instrumentation-redis": {
                requireParentSpan: true,
            },
        }),
    });
    sdk.start();
    // On Bun, https.Server inherits from http.Server: patching https second strips the http server patch,
    // and incoming requests lose their spans. Loading https first keeps both patches.
    require("node:https");
    require("node:http");
    traceBunFetch();
    bullmqTelemetry = new BullMQOtel();
    // Flush buffered telemetry on deploys/restarts.
    process.once("SIGTERM", () => void sdk.shutdown());
}
