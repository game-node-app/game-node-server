import axios from "axios";
import { createHash } from "node:crypto";
import { inspect } from "node:util";
import { AmazonConnectionAuthProvider } from "./amazon-connection-auth.provider";
import {
    AMAZON_DEVICE_TYPE,
    AMAZON_REGISTER_URL,
    deriveAmazonClientId,
} from "./amazon-protocol";
import type { ConnectionAuthState } from "../../connection/connection-auth-state.service";
import { EConnectionType } from "../../connection/connections.constants";
import registerFixture from "./fixtures/register-response.json";

jest.mock("axios");
const post = jest.mocked(axios.post);
const provider = new AmazonConnectionAuthProvider();

const serial = "0123456789ABCDEF0123456789ABCDEF";
const state: ConnectionAuthState = {
    userId: "user-1",
    type: EConnectionType.AMAZON_GAMES,
    codeVerifier: "private-code-verifier",
    metadata: { deviceSerial: serial },
};
const callback = `https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=test-code`;

beforeEach(() => jest.resetAllMocks());

function rendered(error: unknown): string {
    return `${String(error)}${inspect(error)}${JSON.stringify(error)}`;
}

describe("Amazon Games auth init", () => {
    it("returns a fresh state-bound verifier and device serial in the sign-in URL", async () => {
        const result = await provider.initRedirectAuth({
            userId: "user-1",
            state: "game-node-state",
        });
        const url = new URL(result.authorizationUrl);
        const deviceSerial = result.metadata?.deviceSerial;

        expect(url.origin + url.pathname).toBe("https://amazon.com/ap/signin");
        expect(deviceSerial).toMatch(/^[0-9A-F]{32}$/);
        expect(url.searchParams.get("openid.oa2.client_id")).toBe(
            `device:${deriveAmazonClientId(deviceSerial)}`,
        );
        expect(url.searchParams.get("openid.oa2.code_challenge")).toBe(
            createAmazonChallenge(result.codeVerifier!),
        );
        expect(url.searchParams.get("openid.return_to")).toBe(
            "https://www.amazon.com",
        );
        expect(result.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(result.authorizationUrl).not.toContain("game-node-state");
    });

    it("generates a different verifier and serial for every init", async () => {
        const first = await provider.initRedirectAuth({
            userId: "user-1",
            state: "s",
        });
        const second = await provider.initRedirectAuth({
            userId: "user-1",
            state: "s",
        });
        expect(second.codeVerifier).not.toBe(first.codeVerifier);
        expect(second.metadata?.deviceSerial).not.toBe(
            first.metadata?.deviceSerial,
        );
    });
});

describe("Amazon Games auth callback", () => {
    it("registers the device and returns identity and encrypted-credential input", async () => {
        post.mockResolvedValueOnce({ data: registerFixture.body });

        const result = await provider.completeRedirectAuth(
            { code: callback },
            state,
        );

        expect(result).toMatchObject({
            sourceUserId: "amzn1.account.<redacted-account-id>",
            sourceUsername: "<redacted-given-name>",
            credentials: {
                accessToken: "<redacted-access-token>",
                refreshToken: "<redacted-refresh-token>",
                refreshTokenExpiresAt: null,
                providerMetadata: { deviceSerial: serial },
            },
        });
        expect(result.credentials?.expiresAt?.getTime()).toBeGreaterThan(
            Date.now(),
        );
        expect(post).toHaveBeenCalledTimes(1);
        const [url, body, options] = post.mock.calls[0] as any;
        expect(url).toBe(AMAZON_REGISTER_URL);
        expect(options).toMatchObject({
            timeout: 15_000,
            maxRedirects: 0,
        });
        expect(body.auth_data).toMatchObject({
            authorization_code: "test-code",
            client_domain: "DeviceLegacy",
            client_id: deriveAmazonClientId(serial),
            code_algorithm: "SHA-256",
            code_verifier: "private-code-verifier",
        });
        expect(body.registration_data).toMatchObject({
            device_serial: serial,
            device_type: AMAZON_DEVICE_TYPE,
            app_name: "AGSLauncher for Windows",
        });
    });

    it("falls back to the account ID when no display name is returned", async () => {
        const body: any = structuredClone(registerFixture.body);
        delete body.response.success.extensions.customer_info.given_name;
        post.mockResolvedValueOnce({ data: body });

        await expect(
            provider.completeRedirectAuth({ code: callback }, state),
        ).resolves.toMatchObject({
            sourceUserId: "amzn1.account.<redacted-account-id>",
            sourceUsername: "amzn1.account.<redacted-account-id>",
        });
    });

    it.each([
        undefined,
        "",
        "test-code",
        "http://www.amazon.com/?openid.oa2.authorization_code=test-code",
        "https://evil.test/?openid.oa2.authorization_code=test-code",
        "https://www.amazon.com.evil.test/?openid.oa2.authorization_code=test-code",
        "https://user:password@www.amazon.com/?openid.oa2.authorization_code=test-code",
        "https://www.amazon.com:8443/?openid.oa2.authorization_code=test-code",
        "https://www.amazon.com/",
        "https://www.amazon.com/?openid.oa2.authorization_code=a&openid.oa2.authorization_code=b",
        "https://www.amazon.com/?openid.oa2.authorization_code=",
        "https://www.amazon.com/?openid.oa2.authorization_code=a%20b",
    ])("rejects invalid callback %# before any request", async (code) => {
        await expect(
            provider.completeRedirectAuth({ code }, state),
        ).rejects.toMatchObject({ status: 400 });
        expect(post).not.toHaveBeenCalled();
    });

    it.each([
        ["missing verifier", { ...state, codeVerifier: undefined }],
        ["missing serial", { ...state, metadata: {} }],
        ["malformed serial", { ...state, metadata: { deviceSerial: "bad" } }],
    ])("rejects %s before any request", async (_label, savedState) => {
        await expect(
            provider.completeRedirectAuth(
                { code: callback },
                savedState as ConnectionAuthState,
            ),
        ).rejects.toMatchObject({ status: 400 });
        expect(post).not.toHaveBeenCalled();
    });

    it("rejects a registration rejection without returning credentials or secrets", async () => {
        post.mockRejectedValueOnce(
            new Error(`rejected ${callback} private-code-verifier`),
        );

        const error = await provider
            .completeRedirectAuth({ code: callback }, state)
            .catch((cause) => cause);

        expect(error).toMatchObject({
            status: 400,
            message: "Failed to authenticate Amazon Games account",
        });
        expect(rendered(error)).not.toContain("test-code");
        expect(rendered(error)).not.toContain("private-code-verifier");
        expect(rendered(error)).not.toContain("<redacted-access-token>");
        expect(rendered(error)).not.toContain("<redacted-refresh-token>");
    });

    it.each([
        [
            "missing identity",
            (body: any) => {
                delete body.response.success.extensions.customer_info.user_id;
                return body;
            },
        ],
        [
            "missing tokens",
            (body: any) => {
                delete body.response.success.tokens;
                return body;
            },
        ],
        [
            "invalid expiry",
            (body: any) => {
                body.response.success.tokens.bearer.expires_in = 0;
                return body;
            },
        ],
    ])("rejects %s without persisting", async (_label, build) => {
        post.mockResolvedValueOnce({
            data: build(structuredClone(registerFixture.body) as any),
        });

        await expect(
            provider.completeRedirectAuth({ code: callback }, state),
        ).rejects.toMatchObject({
            status: 400,
            message: "Failed to authenticate Amazon Games account",
        });
    });
});

function createAmazonChallenge(verifier: string): string {
    return createHash("sha256").update(verifier, "ascii").digest("base64url");
}
