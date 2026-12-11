import { BadRequestException } from "@nestjs/common";
import { EventEmitter } from "node:events";
import type { IncomingHttpHeaders } from "node:http";
import { PassThrough } from "node:stream";
import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { fetchPublicImage } from "./fetch-public-image";

jest.mock("node:dns/promises", () => ({ lookup: jest.fn() }));
// Only `request` is consumed by fetch-public-image; spreading the real module needs
// jest.requireActual, which Bun does not implement inside a mock factory.
jest.mock("node:https", () => ({ request: jest.fn() }));

const lookupMock = lookup as unknown as jest.Mock;
const requestMock = httpsRequest as unknown as jest.Mock;

type FakeRequest = EventEmitter & { end: jest.Mock; destroy: jest.Mock };
const requests: FakeRequest[] = [];

const reset = () => {
    jest.clearAllMocks();
    requests.length = 0;
};

const reply = (
    status: number,
    headers: IncomingHttpHeaders = {},
    chunks: Buffer[] = [],
) => {
    requestMock.mockImplementation(
        (
            _url: URL,
            _options: unknown,
            callback: (response: unknown) => void,
        ) => {
            const request = new EventEmitter() as FakeRequest;
            request.end = jest.fn(() =>
                setImmediate(() => {
                    const response = new PassThrough() as PassThrough & {
                        statusCode: number;
                        headers: IncomingHttpHeaders;
                    };
                    response.statusCode = status;
                    response.headers = headers;
                    callback(response);
                    for (const chunk of chunks) response.write(chunk);
                    response.end();
                }),
            );
            request.destroy = jest.fn((error?: Error) => {
                if (error) request.emit("error", error);
            });
            requests.push(request);
            return request;
        },
    );
};

const hang = () => {
    requestMock.mockImplementation(() => {
        const request = new EventEmitter() as FakeRequest;
        request.end = jest.fn();
        request.destroy = jest.fn((error?: Error) => {
            if (error) request.emit("error", error);
        });
        requests.push(request);
        return request;
    });
};

const publicAddress = { address: "93.184.216.34", family: 4 };

describe("fetchPublicImage", () => {
    beforeEach(reset);

    it.each(["127.0.0.1", "10.0.0.5", "169.254.169.254", "::ffff:127.0.0.1"])(
        "refuses the non-public address %s without connecting",
        async (address) => {
            lookupMock.mockResolvedValue([
                { address, family: address.includes(":") ? 6 : 4 },
            ]);
            await expect(
                fetchPublicImage("https://images.example/a.png"),
            ).rejects.toMatchObject({
                message: "Image URL must resolve only to public addresses",
            });
            expect(requestMock).not.toHaveBeenCalled();
        },
    );

    it("refuses plain http before resolving or connecting", async () => {
        await expect(
            fetchPublicImage("http://images.example/a.png"),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(lookupMock).not.toHaveBeenCalled();
        expect(requestMock).not.toHaveBeenCalled();
    });

    it("pins the connection to the checked address and sends no credentials", async () => {
        lookupMock.mockResolvedValue([
            publicAddress,
            { address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 },
        ]);
        reply(200, { "content-type": "image/png" }, [Buffer.from("image")]);
        expect(
            (await fetchPublicImage("https://images.example/a.png")).toString(),
        ).toBe("image");
        const [, options] = requestMock.mock.calls[0];
        expect(options.headers).toEqual({ Accept: "image/*" });
        expect(options.timeout).toBeGreaterThan(0);
        expect(options.timeout).toBeLessThanOrEqual(10_000);
        const callback = jest.fn();
        options.lookup("images.example", { all: false }, callback);
        expect(callback).toHaveBeenCalledWith(
            null,
            publicAddress.address,
            publicAddress.family,
        );
    });

    it("rejects a redirect to a private address without following it", async () => {
        lookupMock.mockImplementation(async (hostname: string) =>
            hostname === "private.example"
                ? [{ address: "10.0.0.5", family: 4 }]
                : [publicAddress],
        );
        reply(302, { location: "https://private.example/a.png" });
        await expect(
            fetchPublicImage("https://images.example/a.png"),
        ).rejects.toMatchObject({
            message: "Image URL must resolve only to public addresses",
        });
        expect(lookupMock).toHaveBeenCalledTimes(2);
        expect(requestMock).toHaveBeenCalledTimes(1);
    });

    it("stops when the download times out", async () => {
        lookupMock.mockResolvedValue([publicAddress]);
        hang();
        const pending = fetchPublicImage("https://images.example/a.png");
        await new Promise((resolve) => setImmediate(resolve));
        requests[0].emit("timeout");
        await expect(pending).rejects.toMatchObject({
            message: "Image download timed out",
        });
    });

    it("aborts a body larger than 10 MB", async () => {
        lookupMock.mockResolvedValue([publicAddress]);
        reply(
            200,
            { "content-type": "image/png" },
            Array.from({ length: 11 }, () => Buffer.alloc(1024 * 1024)),
        );
        await expect(
            fetchPublicImage("https://images.example/a.png"),
        ).rejects.toMatchObject({
            message: "Image is larger than 10 MB",
        });
    });
});
