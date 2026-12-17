import { clientIp, dropSpoofedClientIp, parseIpList } from "./client-ip";

function through(headers: Record<string, string>, remoteAddress = "10.0.1.6") {
    const req = { headers, socket: { remoteAddress } } as never;
    dropSpoofedClientIp(req, {} as never, () => undefined);
    return clientIp(req);
}

describe("client IP", () => {
    it("trusts cf-connecting-ip when Traefik saw a Cloudflare peer", () => {
        expect(
            through({
                "x-real-ip": "172.70.1.2",
                "cf-connecting-ip": "198.51.100.1",
            }),
        ).toBe("198.51.100.1");
        expect(
            through({
                "x-real-ip": "2606:4700::1",
                "cf-connecting-ip": "198.51.100.1",
            }),
        ).toBe("198.51.100.1");
    });

    it("ignores cf-connecting-ip from anyone reaching the origin directly", () => {
        expect(
            through({
                "x-real-ip": "203.0.113.7",
                "cf-connecting-ip": "192.0.2.10",
            }),
        ).toBe("203.0.113.7");
        expect(
            through({ "cf-connecting-ip": "192.0.2.10" }, "::ffff:203.0.113.8"),
        ).toBe("203.0.113.8");
    });

    it("parses exact addresses and CIDR ranges, skipping invalid entries", () => {
        const trusted = parseIpList([
            "10.0.3.0/24",
            "203.0.113.7",
            "2001:db8::/32",
            "not-an-ip",
            "10.0.4.0/33",
        ]);
        expect(trusted.check("10.0.3.7", "ipv4")).toBe(true);
        expect(trusted.check("10.0.4.1", "ipv4")).toBe(false);
        expect(trusted.check("203.0.113.7", "ipv4")).toBe(true);
        expect(trusted.check("203.0.113.8", "ipv4")).toBe(false);
        expect(trusted.check("2001:db8::5", "ipv6")).toBe(true);
        expect(trusted.check("2001:db9::5", "ipv6")).toBe(false);
    });
});
