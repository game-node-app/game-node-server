import axios from "axios";
import { BadRequestException, Injectable } from "@nestjs/common";
import type {
    ConnectionProviderAuthStrategy,
    RedirectAuthCallbackResult,
    RedirectAuthInitParams,
    RedirectAuthInitResult,
} from "../../connection/connection-provider.registry";
import type { ConnectionAuthState } from "../../connection/connection-auth-state.service";
import {
    AMAZON_DEVICE_TYPE,
    AMAZON_REGISTER_URL,
    buildAmazonSignInUrl,
    createAmazonDeviceSerial,
    createAmazonPkce,
    deriveAmazonClientId,
    parseAmazonCallbackUrl,
    parseAmazonRegisterResponse,
} from "./amazon-protocol";
import type { AmazonRegistration } from "./amazon-sync.types";

const REGISTER_TIMEOUT_MS = 15_000;
const DEVICE_SERIAL_PATTERN = /^[0-9A-F]{32}$/;

function invalidCallback(message: string): BadRequestException {
    return new BadRequestException(message);
}

@Injectable()
export class AmazonConnectionAuthProvider
    implements ConnectionProviderAuthStrategy
{
    public async initRedirectAuth(
        _params: RedirectAuthInitParams,
    ): Promise<RedirectAuthInitResult> {
        const { verifier, challenge } = createAmazonPkce();
        const serial = createAmazonDeviceSerial();
        return {
            authorizationUrl: buildAmazonSignInUrl({
                clientId: deriveAmazonClientId(serial),
                codeChallenge: challenge,
            }),
            codeVerifier: verifier,
            metadata: { deviceSerial: serial },
        };
    }

    public async completeRedirectAuth(
        callbackParams: Record<string, any>,
        savedState: ConnectionAuthState,
    ): Promise<RedirectAuthCallbackResult> {
        let code: string;
        try {
            code = parseAmazonCallbackUrl(callbackParams?.code);
        } catch {
            throw invalidCallback("Invalid Amazon callback URL");
        }

        const verifier = savedState?.codeVerifier;
        const serial = savedState?.metadata?.deviceSerial;
        if (
            typeof verifier !== "string" ||
            !verifier ||
            typeof serial !== "string" ||
            !DEVICE_SERIAL_PATTERN.test(serial)
        ) {
            throw invalidCallback("Invalid Amazon authentication state");
        }

        let registration: AmazonRegistration;
        try {
            const { data } = await axios.post(
                AMAZON_REGISTER_URL,
                {
                    auth_data: {
                        authorization_code: code,
                        client_domain: "DeviceLegacy",
                        client_id: deriveAmazonClientId(serial),
                        code_algorithm: "SHA-256",
                        code_verifier: verifier,
                        use_global_authentication: false,
                    },
                    registration_data: {
                        app_name: "AGSLauncher for Windows",
                        app_version: "1.0.0",
                        device_model: "Windows",
                        device_name: null,
                        device_serial: serial,
                        device_type: AMAZON_DEVICE_TYPE,
                        domain: "Device",
                        os_version: "10.0.19044.0",
                    },
                    requested_extensions: ["customer_info", "device_info"],
                    requested_token_type: ["bearer", "mac_dms"],
                    user_context_map: {},
                },
                {
                    timeout: REGISTER_TIMEOUT_MS,
                    maxRedirects: 0,
                },
            );
            registration = parseAmazonRegisterResponse(data);
        } catch {
            // No raw Axios error, code, verifier or token may reach logs or responses.
            throw invalidCallback(
                "Failed to authenticate Amazon Games account",
            );
        }

        const now = Date.now();
        const expiresAt = new Date(now + registration.expiresIn * 1000);
        if (
            !Number.isFinite(expiresAt.getTime()) ||
            expiresAt.getTime() <= now
        ) {
            throw invalidCallback(
                "Failed to authenticate Amazon Games account",
            );
        }

        return {
            sourceUserId: registration.accountId,
            sourceUsername:
                registration.displayName?.trim() || registration.accountId,
            credentials: {
                accessToken: registration.accessToken,
                refreshToken: registration.refreshToken,
                expiresAt,
                refreshTokenExpiresAt: null,
                providerMetadata: { deviceSerial: serial },
            },
        };
    }
}
