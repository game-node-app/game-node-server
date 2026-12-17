import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { json } from "node:stream/consumers";

/** Runs the real bootstrap in a child process: instrumentation patches modules globally and must load first. */
const APP = `
require("./src/tracing");
const { dropSpoofedClientIp } = require("./src/utils/client-ip");
const express = require("express");
require("axios"); // loads https, which used to strip the http server patch on Bun
const app = express();
app.use(dropSpoofedClientIp);
app.get("/hello/:id", async (req, res) => {
    await fetch("http://127.0.0.1:" + server.address().port + "/inner?token=secret");
    res.send("ok");
});
app.get("/inner", (req, res) => res.send("ok"));
app.get("/spoofed", (req, res) => res.send("ok"));
const server = app.listen(0, "127.0.0.1", async () => {
    const url = "http://127.0.0.1:" + server.address().port;
    await (await fetch(url + "/hello/1", {
        headers: { "x-real-ip": "172.70.1.2", "cf-connecting-ip": "198.51.100.1" },
    })).text();
    await (await fetch(url + "/spoofed", {
        headers: { "x-real-ip": "203.0.113.7", "cf-connecting-ip": "192.0.2.10" },
    })).text();
    setTimeout(() => process.emit("SIGTERM"), 100);
    setTimeout(() => process.exit(), 1500);
});
`;

interface OtlpSpan {
    traceId: string;
    spanId: string;
    parentSpanId?: string;
    name: string;
    kind: number;
    attributes: { key: string; value: { stringValue?: string } }[];
}

function attribute(span: OtlpSpan | undefined, key: string) {
    return span?.attributes.find((item) => item.key === key)?.value.stringValue;
}

describe("tracing on Bun", () => {
    it("links the request span, named by route, to outgoing fetch calls", async () => {
        const spans: OtlpSpan[] = [];
        const collector = createServer((request, response) => {
            void json(request).then((body) => {
                const { resourceSpans = [] } = body as {
                    resourceSpans?: { scopeSpans: { spans: OtlpSpan[] }[] }[];
                };
                for (const { scopeSpans } of resourceSpans)
                    for (const scope of scopeSpans) spans.push(...scope.spans);
                response.end("{}");
            });
        });
        await once(collector.listen(0, "127.0.0.1"), "listening");
        const { port } = collector.address() as AddressInfo;
        const child = spawn(process.execPath, ["-e", APP], {
            env: {
                ...process.env,
                OTEL_SDK_DISABLED: "false",
                OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}`,
                OTEL_EXPORTER_OTLP_PROTOCOL: "http/json",
                OTEL_TRACES_EXPORTER: "otlp",
                OTEL_LOGS_EXPORTER: "none",
                OTEL_METRICS_EXPORTER: "none",
            },
            stdio: "ignore",
        });
        await once(child, "exit");
        collector.close();

        const request = spans.find(({ name }) => name === "GET /hello/:id");
        expect(request?.kind).toBe(2);
        const call = spans.find(
            ({ parentSpanId }) => parentSpanId === request?.spanId,
        );
        expect(call).toMatchObject({ kind: 3, traceId: request?.traceId });
        expect(JSON.stringify(call)).toContain("/inner");
        expect(JSON.stringify(call)).not.toContain("secret");
        expect(attribute(request, "client.address")).toBe("198.51.100.1");
        expect(
            attribute(
                spans.find(({ name }) => name === "GET /spoofed"),
                "client.address",
            ),
        ).toBe("203.0.113.7");
    });
});
