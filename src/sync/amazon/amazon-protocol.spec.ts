import { createHash } from "node:crypto";
import { inspect } from "node:util";
import entitlementFixture from "./fixtures/entitlements-page.json";
import refreshFixture from "./fixtures/refresh-response.json";
import registerFixture from "./fixtures/register-response.json";
import {
    AMAZON_ENTITLEMENTS_HEADERS,
    amazonHardwareHash,
    buildAmazonSignInUrl,
    createAmazonDeviceSerial,
    createAmazonPkce,
    deriveAmazonClientId,
    parseAmazonCallbackUrl,
    parseAmazonEntitlementPage,
    parseAmazonRefreshResponse,
    parseAmazonRegisterResponse,
} from "./amazon-protocol";
import { ProviderSyncError } from "../provider-sync.error";

function capture(run: () => unknown): ProviderSyncError {
    try {
        run();
    } catch (error) {
        return error as ProviderSyncError;
    }
    throw new Error("expected the protocol helper to throw");
}

function rendered(error: unknown): string {
    return `${String(error)}${inspect(error)}${JSON.stringify(error)}`;
}

function registrationBody(): any {
    return structuredClone(registerFixture.body);
}

describe("Amazon Games protocol constants", () => {
    it("uses the pinned launcher entitlement headers", () => {
        expect(AMAZON_ENTITLEMENTS_HEADERS).toEqual({
            "X-Amz-Target":
                "com.amazon.animusdistributionservice.entitlement.AnimusEntitlementsService.GetEntitlements",
            UserAgent: "com.amazon.agslauncher.win/3.0.9202.1",
            "Content-Type": "application/json",
            "Content-Encoding": "amz-1.0",
        });
    });
});

describe("Amazon Games device helpers", () => {
    it("derives nile's client ID for a fixed serial", () => {
        expect(deriveAmazonClientId("A1B2C3D4E5F60718293A4B5C6D7E8F90")).toBe(
            "4131423243334434453546363037313832393341344235433644374538463930234132554d56484f58375550345637",
        );
    });

    it("hashes the serial exactly like nile's hardwareHash", () => {
        expect(amazonHardwareHash("A1B2C3D4E5F60718293A4B5C6D7E8F90")).toBe(
            "647B8AE4BF4F391DD4DD5B38326EAD72A61AB5372F956C7CCFAEE98E753A965B",
        );
    });

    it("generates a 32-character uppercase hex serial", () => {
        expect(createAmazonDeviceSerial()).toMatch(/^[0-9A-F]{32}$/);
    });

    it("generates a 32-byte base64url PKCE pair", () => {
        const { verifier, challenge } = createAmazonPkce();
        expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(challenge).toBe(
            createHash("sha256").update(verifier, "ascii").digest("base64url"),
        );
    });
});

describe("Amazon Games sign-in URL", () => {
    it("builds the pinned OpenID/OAuth2 request", () => {
        const url = new URL(
            buildAmazonSignInUrl({
                clientId: "deadbeef",
                codeChallenge: "code-challenge",
            }),
        );
        expect(url.origin).toBe("https://amazon.com");
        expect(url.pathname).toBe("/ap/signin");
        expect(url.searchParams.get("openid.ns")).toBe(
            "http://specs.openid.net/auth/2.0",
        );
        expect(url.searchParams.get("openid.mode")).toBe("checkid_setup");
        expect(url.searchParams.get("openid.oa2.scope")).toBe(
            "device_auth_access",
        );
        expect(url.searchParams.get("openid.ns.oa2")).toBe(
            "http://www.amazon.com/ap/ext/oauth/2",
        );
        expect(url.searchParams.get("openid.oa2.response_type")).toBe("code");
        expect(url.searchParams.get("openid.oa2.code_challenge_method")).toBe(
            "S256",
        );
        expect(url.searchParams.get("openid.oa2.client_id")).toBe(
            "device:deadbeef",
        );
        expect(url.searchParams.get("openid.oa2.code_challenge")).toBe(
            "code-challenge",
        );
        expect(url.searchParams.get("marketPlaceId")).toBe("ATVPDKIKX0DER");
        expect(url.searchParams.get("openid.return_to")).toBe(
            "https://www.amazon.com",
        );
        expect(url.searchParams.get("openid.assoc_handle")).toBe(
            "amzn_sonic_games_launcher",
        );
        expect(url.searchParams.get("pageId")).toBe(
            "amzn_sonic_games_launcher",
        );
    });
});

describe("Amazon Games callback URL", () => {
    const acceptedUrls: Array<[string, string, string]> = [
        [
            "amazon.com root",
            "https://www.amazon.com/?openid.oa2.authorization_code=test-code",
            "test-code",
        ],
        [
            "maplanding path and decoding",
            "https://amazon.com/ap/maplanding?openid.mode=id_res&openid.oa2.authorization_code=test%2Bcode",
            "test+code",
        ],
        [
            "explicit default port",
            "https://www.amazon.com:443/?openid.oa2.authorization_code=test-code",
            "test-code",
        ],
        [
            "maximum code length",
            `https://www.amazon.com/?openid.oa2.authorization_code=${"x".repeat(2048)}`,
            "x".repeat(2048),
        ],
    ];

    it.each(acceptedUrls)("accepts %s", (_label, input, expected) => {
        expect(parseAmazonCallbackUrl(input)).toBe(expected);
    });

    const rejectedUrls: Array<[string, unknown]> = [
        ["undefined", undefined],
        ["null", null],
        ["object", {}],
        ["plain text", "not a url"],
        [
            "http scheme",
            "http://www.amazon.com/?openid.oa2.authorization_code=test-code",
        ],
        [
            "foreign host suffix",
            "https://amazon.com.evil.test/?openid.oa2.authorization_code=test-code",
        ],
        [
            "foreign marketplace",
            "https://www.amazon.co.uk/?openid.oa2.authorization_code=test-code",
        ],
        [
            "foreign subdomain",
            "https://foo.amazon.com/?openid.oa2.authorization_code=test-code",
        ],
        [
            "credentials",
            "https://user:pass@www.amazon.com/?openid.oa2.authorization_code=test-code",
        ],
        [
            "nonstandard port",
            "https://www.amazon.com:8443/?openid.oa2.authorization_code=test-code",
        ],
        ["missing code", "https://www.amazon.com/"],
        [
            "duplicate code",
            "https://www.amazon.com/?openid.oa2.authorization_code=a&openid.oa2.authorization_code=b",
        ],
        [
            "empty code",
            "https://www.amazon.com/?openid.oa2.authorization_code=",
        ],
        [
            "whitespace code",
            "https://www.amazon.com/?openid.oa2.authorization_code=a%20b",
        ],
        [
            "oversized code",
            `https://www.amazon.com/?openid.oa2.authorization_code=${"x".repeat(2049)}`,
        ],
        ["oversized URL", `https://www.amazon.com/?${"a".repeat(8192)}`],
    ];

    it.each(rejectedUrls)("rejects %s", (_label, input) => {
        expect(capture(() => parseAmazonCallbackUrl(input))).toMatchObject({
            outcome: "incomplete",
            message: "Invalid Amazon callback URL",
        });
    });

    it("never exposes a pasted authorization code or verifier", () => {
        const secret = "private-authorization-code";
        const verifier = "private-code-verifier";
        const error = capture(() =>
            parseAmazonCallbackUrl(
                `https://www.amazon.com/?openid.oa2.authorization_code=${secret}&openid.oa2.authorization_code=other&openid.oa2.code_verifier=${verifier}`,
            ),
        );
        expect(rendered(error)).not.toContain(secret);
        expect(rendered(error)).not.toContain(verifier);
        expect(error.cause).toBeUndefined();
    });
});

describe("Amazon Games device-registration response", () => {
    it("parses the real-account register shape with redacted values", () => {
        expect(parseAmazonRegisterResponse(registerFixture.body)).toEqual({
            accountId: "amzn1.account.<redacted-account-id>",
            displayName: "<redacted-given-name>",
            accessToken: "<redacted-access-token>",
            refreshToken: "<redacted-refresh-token>",
            expiresIn: 3600,
            deviceSerial: "0123456789ABCDEF0123456789ABCDEF",
        });
    });

    it.each([3600, "3600"])(
        "accepts %p as a finite positive expiry",
        (value) => {
            const body = registrationBody();
            body.response.success.tokens.bearer.expires_in = value;
            expect(parseAmazonRegisterResponse(body).expiresIn).toBe(3600);
        },
    );

    it("accepts a response without the optional display name and serial", () => {
        const body = registrationBody();
        delete body.response.success.extensions.customer_info.given_name;
        delete body.response.success.extensions.device_info;
        expect(parseAmazonRegisterResponse(body)).toEqual({
            accountId: "amzn1.account.<redacted-account-id>",
            accessToken: "<redacted-access-token>",
            refreshToken: "<redacted-refresh-token>",
            expiresIn: 3600,
        });
    });

    const invalidRegistrations: Array<[string, (body: any) => any]> = [
        ["missing response", () => ({})],
        ["missing success", () => ({ response: {} })],
        [
            "missing bearer tokens",
            (body: any) => {
                delete body.response.success.tokens;
                return body;
            },
        ],
        [
            "empty access token",
            (body: any) => {
                body.response.success.tokens.bearer.access_token = "";
                return body;
            },
        ],
        [
            "header injection in access token",
            (body: any) => {
                body.response.success.tokens.bearer.access_token =
                    "access\r\nX-Test: value";
                return body;
            },
        ],
        [
            "missing access token",
            (body: any) => {
                delete body.response.success.tokens.bearer.access_token;
                return body;
            },
        ],
        [
            "missing refresh token",
            (body: any) => {
                delete body.response.success.tokens.bearer.refresh_token;
                return body;
            },
        ],
        [
            "empty refresh token",
            (body: any) => {
                body.response.success.tokens.bearer.refresh_token = "";
                return body;
            },
        ],
        [
            "missing expiry",
            (body: any) => {
                delete body.response.success.tokens.bearer.expires_in;
                return body;
            },
        ],
        [
            "non-digit expiry string",
            (body: any) => {
                body.response.success.tokens.bearer.expires_in = "abc";
                return body;
            },
        ],
        [
            "zero expiry string",
            (body: any) => {
                body.response.success.tokens.bearer.expires_in = "0";
                return body;
            },
        ],
        [
            "empty expiry string",
            (body: any) => {
                body.response.success.tokens.bearer.expires_in = "";
                return body;
            },
        ],
        [
            "scientific expiry string",
            (body: any) => {
                body.response.success.tokens.bearer.expires_in = "3.5e3";
                return body;
            },
        ],
        [
            "zero expiry",
            (body: any) => {
                body.response.success.tokens.bearer.expires_in = 0;
                return body;
            },
        ],
        [
            "negative expiry",
            (body: any) => {
                body.response.success.tokens.bearer.expires_in = -1;
                return body;
            },
        ],
        [
            "infinite expiry",
            (body: any) => {
                body.response.success.tokens.bearer.expires_in = Infinity;
                return body;
            },
        ],
        [
            "NaN expiry",
            (body: any) => {
                body.response.success.tokens.bearer.expires_in = NaN;
                return body;
            },
        ],
        [
            "missing customer info",
            (body: any) => {
                delete body.response.success.extensions.customer_info;
                return body;
            },
        ],
        [
            "missing account identity",
            (body: any) => {
                delete body.response.success.extensions.customer_info.user_id;
                return body;
            },
        ],
        [
            "empty account identity",
            (body: any) => {
                body.response.success.extensions.customer_info.user_id = "";
                return body;
            },
        ],
        [
            "numeric account identity",
            (body: any) => {
                body.response.success.extensions.customer_info.user_id = 123;
                return body;
            },
        ],
        [
            "numeric display name",
            (body: any) => {
                body.response.success.extensions.customer_info.given_name = 123;
                return body;
            },
        ],
        [
            "numeric device serial",
            (body: any) => {
                body.response.success.extensions.device_info.device_serial_number = 123;
                return body;
            },
        ],
    ];

    it.each(invalidRegistrations)("rejects %s", (_label, build) => {
        expect(
            capture(() =>
                parseAmazonRegisterResponse(build(registrationBody())),
            ),
        ).toMatchObject({
            outcome: "incomplete",
            message: "Invalid Amazon registration response",
        });
    });

    it("never exposes registration tokens or identity on failure", () => {
        const body = registrationBody();
        body.response.success.extensions.customer_info.user_id = "";
        const error = capture(() => parseAmazonRegisterResponse(body));
        const output = rendered(error);
        expect(output).not.toContain("<redacted-access-token>");
        expect(output).not.toContain("<redacted-refresh-token>");
        expect(output).not.toContain("<redacted-account-id>");
        expect(error.cause).toBeUndefined();
    });
});

describe("Amazon Games refresh response", () => {
    it("parses the real-account refresh shape with redacted values", () => {
        expect(parseAmazonRefreshResponse(refreshFixture.body)).toEqual({
            accessToken: "<redacted-access-token>",
            expiresIn: 3600,
        });
    });

    it.each([3600, "3600"])(
        "accepts %p as a finite positive expiry",
        (value) => {
            expect(
                parseAmazonRefreshResponse({
                    access_token: "new-access-token",
                    expires_in: value,
                }).expiresIn,
            ).toBe(3600);
        },
    );

    it("preserves an optional replacement refresh token", () => {
        expect(
            parseAmazonRefreshResponse({
                access_token: "new-access-token",
                refresh_token: "new-refresh-token",
                expires_in: 3600,
            }),
        ).toEqual({
            accessToken: "new-access-token",
            refreshToken: "new-refresh-token",
            expiresIn: 3600,
        });
    });

    it("treats a null or empty replacement refresh token as absent", () => {
        for (const refreshToken of [null, ""]) {
            expect(
                parseAmazonRefreshResponse({
                    access_token: "new-access-token",
                    refresh_token: refreshToken,
                    expires_in: 3600,
                }),
            ).toEqual({ accessToken: "new-access-token", expiresIn: 3600 });
        }
    });

    const invalidRefreshResponses: Array<[string, () => any]> = [
        ["missing access token", () => ({ expires_in: 3600 })],
        ["empty access token", () => ({ access_token: "", expires_in: 3600 })],
        [
            "zero expiry",
            () => ({ access_token: "new-access-token", expires_in: 0 }),
        ],
        [
            "negative expiry",
            () => ({ access_token: "new-access-token", expires_in: -1 }),
        ],
        [
            "non-digit expiry string",
            () => ({ access_token: "new-access-token", expires_in: "abc" }),
        ],
        [
            "zero expiry string",
            () => ({ access_token: "new-access-token", expires_in: "0" }),
        ],
        [
            "empty expiry string",
            () => ({ access_token: "new-access-token", expires_in: "" }),
        ],
        [
            "scientific expiry string",
            () => ({
                access_token: "new-access-token",
                expires_in: "3.5e3",
            }),
        ],
    ];

    it.each(invalidRefreshResponses)("rejects %s", (_label, build) => {
        expect(
            capture(() => parseAmazonRefreshResponse(build())),
        ).toMatchObject({
            outcome: "incomplete",
            message: "Invalid Amazon token response",
        });
    });

    it("never exposes tokens on failure", () => {
        const secret = "private-refresh-token";
        const error = capture(() =>
            parseAmazonRefreshResponse({
                access_token: "",
                refresh_token: secret,
                expires_in: Infinity,
            }),
        );
        expect(rendered(error)).not.toContain(secret);
        expect(error.cause).toBeUndefined();
    });
});

describe("Amazon Games entitlement page", () => {
    it("parses product IDs verbatim and omits the Fuel item from the mixed fixture", () => {
        expect(parseAmazonEntitlementPage(entitlementFixture.body)).toEqual({
            entitlements: [
                {
                    productId:
                        "amzn1.adg.product.00000000-0000-4000-8000-000000000001",
                    title: "<redacted-title>",
                },
                {
                    productId:
                        "amzn1.adg.product.00000000-0000-4000-8000-000000000002",
                    title: "<redacted-title>",
                },
            ],
            nextToken: "<redacted-next-token>",
        });
    });

    it("excludes only the recorded Fuel product line", () => {
        const page = parseAmazonEntitlementPage({
            entitlements: [
                {
                    product: {
                        id: "amzn1.adg.product.fuel",
                        productLine: "Twitch:FuelEntitlement",
                    },
                },
                {
                    product: {
                        id: "amzn1.adg.product.other-line",
                        productLine: "Game",
                    },
                },
                { product: { id: "amzn1.adg.product.no-line" } },
            ],
        });
        expect(page.entitlements).toEqual([
            { productId: "amzn1.adg.product.other-line" },
            { productId: "amzn1.adg.product.no-line" },
        ]);
    });

    it("accepts an empty library", () => {
        expect(parseAmazonEntitlementPage({ entitlements: [] })).toEqual({
            entitlements: [],
            nextToken: undefined,
        });
    });

    it("treats null or empty continuation tokens as absent", () => {
        for (const nextToken of [null, ""]) {
            expect(
                parseAmazonEntitlementPage({ entitlements: [], nextToken }),
            ).toEqual({ entitlements: [], nextToken: undefined });
        }
    });

    it("keeps an untitled entitlement without inventing a title", () => {
        expect(
            parseAmazonEntitlementPage({
                entitlements: [
                    { product: { id: "amzn1.adg.product.id", title: "" } },
                    { product: { id: "amzn1.adg.product.no-title" } },
                ],
            }),
        ).toEqual({
            entitlements: [
                { productId: "amzn1.adg.product.id" },
                { productId: "amzn1.adg.product.no-title" },
            ],
            nextToken: undefined,
        });
    });

    const invalidPages: Array<[string, unknown]> = [
        ["undefined", undefined],
        ["null", null],
        ["empty object", {}],
        ["non-array entitlements", { entitlements: {} }],
        ["null entitlements", { entitlements: null }],
        ["missing product", { entitlements: [{}] }],
        ["null product", { entitlements: [{ product: null }] }],
        ["numeric product ID", { entitlements: [{ product: { id: 123 } }] }],
        ["empty product ID", { entitlements: [{ product: { id: "" } }] }],
        [
            "whitespace product ID",
            { entitlements: [{ product: { id: "  " } }] },
        ],
        [
            "numeric title",
            { entitlements: [{ product: { id: "id", title: 123 } }] },
        ],
        ["numeric next token", { entitlements: [], nextToken: 123 }],
        ["whitespace next token", { entitlements: [], nextToken: "bad token" }],
    ];

    it.each(invalidPages)("rejects %s", (_label, input) => {
        expect(capture(() => parseAmazonEntitlementPage(input))).toMatchObject({
            outcome: "incomplete",
            message: "Invalid Amazon entitlement page",
        });
    });
});
