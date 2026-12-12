import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { ProviderSyncError } from "../provider-sync.error";
import type {
    AmazonEntitlementPage,
    AmazonRefreshedToken,
    AmazonRegistration,
} from "./amazon-sync.types";

// Amazon Games launcher protocol, pinned to imLinguin/nile 5647d1532551895afc3c1ed85892e80d97abac70
// and recorded in the change's contract-evidence.md. These are public client values.
export const AMAZON_SIGN_IN_URL = "https://amazon.com/ap/signin";
export const AMAZON_RETURN_TO = "https://www.amazon.com";
export const AMAZON_MARKETPLACE_ID = "ATVPDKIKX0DER";
export const AMAZON_ASSOC_HANDLE = "amzn_sonic_games_launcher";
export const AMAZON_DEVICE_TYPE = "A2UMVHOX7UP4V7";

export const AMAZON_REGISTER_URL = "https://api.amazon.com/auth/register";
export const AMAZON_TOKEN_URL = "https://api.amazon.com/auth/token";

export const AMAZON_ENTITLEMENTS_URL =
    "https://gaming.amazon.com/api/distribution/entitlements";
export const AMAZON_ENTITLEMENTS_TARGET =
    "com.amazon.animusdistributionservice.entitlement.AnimusEntitlementsService.GetEntitlements";
export const AMAZON_ENTITLEMENTS_CLIENT_ID = "Sonic";
export const AMAZON_ENTITLEMENTS_KEY_ID =
    "d5dc8b8b-86c8-4fc4-ae93-18c0def5314d";
export const AMAZON_ENTITLEMENTS_MAX_RESULTS = 50;
export const AMAZON_LAUNCHER_USER_AGENT =
    "com.amazon.agslauncher.win/3.0.9202.1";
export const AMAZON_ENTITLEMENTS_HEADERS = {
    "X-Amz-Target": AMAZON_ENTITLEMENTS_TARGET,
    UserAgent: AMAZON_LAUNCHER_USER_AGENT,
    "Content-Type": "application/json",
    "Content-Encoding": "amz-1.0",
} as const;

const CALLBACK_HOSTS = new Set(["amazon.com", "www.amazon.com"]);
const MAX_CALLBACK_URL_LENGTH = 8192;
const MAX_CODE_LENGTH = 2048;

const tokenValue = z.string().regex(/^\S+$/).max(8192);
// Registration returns seconds as a digit string ("3600"); refresh returns a number.
const expiresIn = z
    .union([z.number(), z.string().regex(/^\d+$/)])
    .transform(Number)
    .refine((value) => Number.isFinite(value) && value > 0);
const optionalName = z
    .string()
    .nullish()
    .transform((value) => (value && value.trim() ? value : undefined));
const optionalToken = z
    .union([z.literal(""), z.null(), tokenValue])
    .optional()
    .transform((value) => value || undefined);

// Playnite's official Amazon Games plugin skips Fuel items (JosefNemec/PlayniteExtensions 886468f65724e6fd104f3a09847a17ba57cfb430).
const NON_GAME_PRODUCT_LINE = "Twitch:FuelEntitlement";

const registerResponse = z.object({
    response: z.object({
        success: z.object({
            tokens: z.object({
                bearer: z.object({
                    access_token: tokenValue,
                    refresh_token: tokenValue,
                    expires_in: expiresIn,
                }),
            }),
            extensions: z.object({
                customer_info: z.object({
                    user_id: tokenValue,
                    given_name: optionalName,
                }),
                device_info: z
                    .object({
                        device_serial_number: optionalToken,
                    })
                    .nullish(),
            }),
        }),
    }),
});

const refreshResponse = z.object({
    access_token: tokenValue,
    refresh_token: optionalToken,
    expires_in: expiresIn,
});

const entitlementPage = z.object({
    entitlements: z.array(
        z.object({
            product: z.object({
                id: tokenValue,
                title: optionalName,
                productLine: z.unknown().optional(),
            }),
        }),
    ),
    nextToken: optionalToken,
});

function invalid(message: string): ProviderSyncError {
    return new ProviderSyncError("incomplete", message);
}

export function createAmazonPkce(): {
    verifier: string;
    challenge: string;
} {
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256")
        .update(verifier, "ascii")
        .digest("base64url");
    return { verifier, challenge };
}

export function createAmazonDeviceSerial(): string {
    return randomBytes(16).toString("hex").toUpperCase();
}

export function deriveAmazonClientId(serial: string): string {
    return Buffer.from(`${serial}#${AMAZON_DEVICE_TYPE}`, "ascii").toString(
        "hex",
    );
}

export function amazonHardwareHash(serial: string): string {
    return createHash("sha256")
        .update(serial, "ascii")
        .digest("hex")
        .toUpperCase();
}

export function buildAmazonSignInUrl(input: {
    clientId: string;
    codeChallenge: string;
}): string {
    const url = new URL(AMAZON_SIGN_IN_URL);
    url.search = new URLSearchParams({
        "openid.ns": "http://specs.openid.net/auth/2.0",
        "openid.claimed_id":
            "http://specs.openid.net/auth/2.0/identifier_select",
        "openid.identity": "http://specs.openid.net/auth/2.0/identifier_select",
        "openid.mode": "checkid_setup",
        "openid.oa2.scope": "device_auth_access",
        "openid.ns.oa2": "http://www.amazon.com/ap/ext/oauth/2",
        "openid.oa2.response_type": "code",
        "openid.oa2.code_challenge_method": "S256",
        "openid.oa2.client_id": `device:${input.clientId}`,
        language: "en_US",
        marketPlaceId: AMAZON_MARKETPLACE_ID,
        "openid.return_to": AMAZON_RETURN_TO,
        "openid.pape.max_auth_age": "0",
        "openid.assoc_handle": AMAZON_ASSOC_HANDLE,
        pageId: AMAZON_ASSOC_HANDLE,
        "openid.oa2.code_challenge": input.codeChallenge,
    }).toString();
    return url.toString();
}

export function parseAmazonCallbackUrl(input: unknown): string {
    try {
        if (
            typeof input !== "string" ||
            input.length > MAX_CALLBACK_URL_LENGTH
        ) {
            throw new Error();
        }
        const url = new URL(input);
        const codes = url.searchParams.getAll("openid.oa2.authorization_code");
        if (
            url.protocol !== "https:" ||
            !CALLBACK_HOSTS.has(url.hostname) ||
            url.port ||
            url.username ||
            url.password ||
            codes.length !== 1 ||
            !codes[0] ||
            codes[0].length > MAX_CODE_LENGTH ||
            /\s/.test(codes[0])
        ) {
            throw new Error();
        }
        return codes[0];
    } catch {
        throw invalid("Invalid Amazon callback URL");
    }
}

export function parseAmazonRegisterResponse(data: unknown): AmazonRegistration {
    const parsed = registerResponse.safeParse(data);
    if (!parsed.success) {
        throw invalid("Invalid Amazon registration response");
    }
    const success = parsed.data.response.success;
    return {
        accountId: success.extensions.customer_info.user_id,
        displayName: success.extensions.customer_info.given_name,
        accessToken: success.tokens.bearer.access_token,
        refreshToken: success.tokens.bearer.refresh_token,
        expiresIn: success.tokens.bearer.expires_in,
        deviceSerial: success.extensions.device_info?.device_serial_number,
    };
}

export function parseAmazonRefreshResponse(
    data: unknown,
): AmazonRefreshedToken {
    const parsed = refreshResponse.safeParse(data);
    if (!parsed.success) {
        throw invalid("Invalid Amazon token response");
    }
    return {
        accessToken: parsed.data.access_token,
        refreshToken: parsed.data.refresh_token,
        expiresIn: parsed.data.expires_in,
    };
}

export function parseAmazonEntitlementPage(
    data: unknown,
): AmazonEntitlementPage {
    const parsed = entitlementPage.safeParse(data);
    if (!parsed.success) {
        throw invalid("Invalid Amazon entitlement page");
    }
    return {
        entitlements: parsed.data.entitlements
            .filter(
                (item) => item.product.productLine !== NON_GAME_PRODUCT_LINE,
            )
            .map((item) =>
                item.product.title
                    ? {
                          productId: item.product.id,
                          title: item.product.title,
                      }
                    : { productId: item.product.id },
            ),
        nextToken: parsed.data.nextToken,
    };
}
