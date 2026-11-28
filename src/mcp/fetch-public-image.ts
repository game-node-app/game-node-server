import { BadRequestException } from "@nestjs/common";
import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import type { IncomingHttpHeaders } from "node:http";
import { BlockList, isIP, isIPv6 } from "node:net";

const MAX_BYTES = 10 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

const blocked = new BlockList();
blocked.addSubnet("0.0.0.0", 8, "ipv4");
blocked.addSubnet("10.0.0.0", 8, "ipv4");
blocked.addSubnet("100.64.0.0", 10, "ipv4");
blocked.addSubnet("127.0.0.0", 8, "ipv4");
blocked.addSubnet("169.254.0.0", 16, "ipv4");
blocked.addSubnet("172.16.0.0", 12, "ipv4");
blocked.addSubnet("192.168.0.0", 16, "ipv4");
blocked.addSubnet("224.0.0.0", 4, "ipv4");
blocked.addSubnet("240.0.0.0", 4, "ipv4");
blocked.addAddress("::", "ipv6");
blocked.addAddress("::1", "ipv6");
blocked.addSubnet("fc00::", 7, "ipv6");
blocked.addSubnet("fe80::", 10, "ipv6");
blocked.addSubnet("ff00::", 8, "ipv6");

// net.BlockList matches IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1) against the IPv4 rules.
function isPublic(address: string) {
    return (
        isIP(address) !== 0 &&
        !blocked.check(address, isIPv6(address) ? "ipv6" : "ipv4")
    );
}

type Fetched = { status: number; headers: IncomingHttpHeaders; body?: Buffer };

function download(
    url: URL,
    address: string,
    family: number,
    timeout: number,
): Promise<Fetched> {
    return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (error: unknown, value?: Fetched) => {
            if (settled) return;
            settled = true;
            if (error) reject(error);
            else resolve(value!);
        };
        const request = httpsRequest(
            url,
            {
                timeout,
                headers: { Accept: "image/*" },
                // Pin the connection to the address checked above so a DNS rebind cannot swap it.
                lookup: (_hostname, options, callback) => {
                    if (options.all) callback(null, [{ address, family }]);
                    else callback(null, address, family);
                },
            },
            (response) => {
                const status = response.statusCode ?? 0;
                if (REDIRECTS.has(status)) {
                    response.resume();
                    finish(undefined, { status, headers: response.headers });
                    return;
                }
                const chunks: Buffer[] = [];
                let size = 0;
                response.on("data", (chunk: Buffer) => {
                    size += chunk.length;
                    if (size > MAX_BYTES) {
                        response.destroy();
                        request.destroy();
                        finish(
                            new BadRequestException(
                                "Image is larger than 10 MB",
                            ),
                        );
                        return;
                    }
                    chunks.push(chunk);
                });
                response.on("end", () =>
                    finish(undefined, {
                        status,
                        headers: response.headers,
                        body: Buffer.concat(chunks),
                    }),
                );
                response.on("error", (error) => finish(error));
            },
        );
        request.on("timeout", () =>
            request.destroy(
                new BadRequestException("Image download timed out"),
            ),
        );
        request.on("error", (error) => finish(error));
        request.end();
    });
}

/** Fetches an image over HTTPS from a host that resolves only to public addresses. */
export async function fetchPublicImage(url: string): Promise<Buffer> {
    let target: URL;
    try {
        target = new URL(url);
    } catch {
        throw new BadRequestException("Image URL is invalid");
    }
    const deadline = Date.now() + TIMEOUT_MS;
    for (let redirects = 0; ; redirects++) {
        if (target.protocol !== "https:")
            throw new BadRequestException("Image URL must use https");
        if (target.username || target.password)
            throw new BadRequestException(
                "Image URL must not include credentials",
            );
        const hostname = target.hostname.replace(/^\[|\]$/g, "");
        const addresses = await lookup(hostname, { all: true }).catch(() => {
            throw new BadRequestException("Image host could not be resolved");
        });
        if (
            !addresses.length ||
            addresses.some(({ address }) => !isPublic(address))
        ) {
            throw new BadRequestException(
                "Image URL must resolve only to public addresses",
            );
        }
        const { address, family } = addresses[0];
        const remaining = deadline - Date.now();
        if (remaining <= 0)
            throw new BadRequestException("Image download timed out");
        const response = await download(
            target,
            address,
            family,
            remaining,
        ).catch((error: unknown) => {
            throw error instanceof BadRequestException
                ? error
                : new BadRequestException("Image could not be downloaded");
        });
        if (!REDIRECTS.has(response.status)) {
            if (response.status !== 200)
                throw new BadRequestException(
                    `Image URL returned HTTP ${response.status}`,
                );
            return response.body!;
        }
        if (redirects === MAX_REDIRECTS)
            throw new BadRequestException(
                "Image URL redirected too many times",
            );
        const location = response.headers.location;
        if (!location)
            throw new BadRequestException("Image redirect has no location");
        try {
            target = new URL(
                Array.isArray(location) ? location[0] : location,
                target,
            );
        } catch {
            throw new BadRequestException("Image redirect is invalid");
        }
    }
}
