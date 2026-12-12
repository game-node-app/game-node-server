import { forwardRef, Inject, Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { EntityManager, Repository } from "typeorm";
import { InjectQueue } from "@nestjs/bullmq";
import { Queue } from "bullmq";
import { randomUUID } from "node:crypto";
import axios, { AxiosError } from "axios";
import { uncancellableProviderCall } from "../../player-sync-attempt";
import { providerFailure, ProviderSyncError } from "../../provider-sync.error";
import {
    acquireTokenLock,
    releaseTokenLock,
    renewTokenLock,
    TOKEN_LOCK_MS,
} from "../../connection-token-lock";
import { PLAYER_PROVIDER_BUDGET_QUEUE } from "../../player-provider-budget.service";
import { UserConnection } from "../../../connection/entity/user-connection.entity";
import { ConnectionCredentialService } from "../../../connection/connection-credential.service";
import { markReauthRequired } from "../../../connection/mark-reauth-required";
import {
    EConnectionAuthStatus,
    EConnectionType,
} from "../../../connection/connections.constants";
import {
    AMAZON_TOKEN_URL,
    parseAmazonRefreshResponse,
} from "../amazon-protocol";
import type { AmazonRefreshedToken, AmazonSession } from "../amazon-sync.types";
import type { PlaintextConnectionCredentials } from "../../../connection/connection-credential.service";

const SAFETY_BUFFER_MS = 5 * 60 * 1000;

interface AmazonRefreshErrorBody {
    error?: unknown;
    error_description?: unknown;
    response?: { error?: { code?: unknown; message?: unknown } };
}

// Captured Amazon rejection of an unusable source_token: HTTP 400 InvalidValue.
// An invalid_grant/InvalidToken code is terminal even though only LWA documents it so far.
function isTerminalRefreshRejection(status: number, data: unknown): boolean {
    if (status !== 400) return false;
    const body = (data ?? {}) as AmazonRefreshErrorBody;
    const codes = [body.error, body.response?.error?.code];
    if (
        codes.some(
            (code) => code === "invalid_grant" || code === "InvalidToken",
        )
    )
        return true;
    if (!codes.includes("InvalidValue")) return false;
    return [body.error_description, body.response?.error?.message].some(
        (message) =>
            typeof message === "string" && message.includes("source_token"),
    );
}

async function requestAmazonRefreshToken(
    refreshToken: string,
): Promise<AmazonRefreshedToken> {
    let data: unknown;
    try {
        ({ data } = await axios.post<unknown>(
            AMAZON_TOKEN_URL,
            {
                source_token: refreshToken,
                source_token_type: "refresh_token",
                requested_token_type: "access_token",
                app_name: "AGSLauncher for Windows",
                app_version: "1.0.0",
            },
            { timeout: 15_000, maxRedirects: 0 },
        ));
    } catch (cause) {
        const response = (
            cause as AxiosError<AmazonRefreshErrorBody> | null | undefined
        )?.response;
        if (
            !response ||
            !isTerminalRefreshRejection(response.status, response.data)
        ) {
            const failure = providerFailure("amazongames", cause);
            // Discard the raw Axios cause: its config can contain the refresh token.
            throw new ProviderSyncError(
                failure.outcome,
                "Amazon Games authentication request failed",
                undefined,
                failure.status,
                failure.retryAfterMs,
            );
        }
        throw new ProviderSyncError(
            "reauth_required",
            "Amazon Games refresh token revoked or expired",
        );
    }
    return parseAmazonRefreshResponse(data);
}

@Injectable()
export class AmazonSyncAuthService {
    constructor(
        @InjectRepository(UserConnection)
        private readonly connectionRepository: Repository<UserConnection>,
        @Inject(forwardRef(() => ConnectionCredentialService))
        private readonly credentialService: ConnectionCredentialService,
        @InjectQueue(PLAYER_PROVIDER_BUDGET_QUEUE)
        private readonly queue: Queue,
    ) {}

    private isFresh(expiresAt?: Date | null) {
        return (
            !!expiresAt &&
            new Date(expiresAt).getTime() - Date.now() > SAFETY_BUFFER_MS
        );
    }

    private refreshedCredentials(
        token: AmazonRefreshedToken,
        current: PlaintextConnectionCredentials,
    ): PlaintextConnectionCredentials {
        const now = Date.now();
        const expiresAt = new Date(now + token.expiresIn * 1000);
        if (
            !Number.isFinite(expiresAt.getTime()) ||
            expiresAt.getTime() <= now
        ) {
            throw new ProviderSyncError(
                "incomplete",
                "Invalid Amazon token expiry",
            );
        }
        return {
            accessToken: token.accessToken,
            // Amazon only rotates the refresh token if a replacement is returned.
            refreshToken: token.refreshToken ?? current.refreshToken,
            expiresAt,
            refreshTokenExpiresAt: null,
            // The device serial is needed for the entitlements hardwareHash.
            providerMetadata: current.providerMetadata,
        };
    }

    /**
     * Resolves by profile, not by Amazon account: several profiles may link the same
     * Amazon account, and each must only use and mark its own connection row.
     */
    private async findConnection(
        profileUserId: string,
        accountId: string,
    ): Promise<UserConnection> {
        const connection = await this.connectionRepository.findOne({
            where: { type: EConnectionType.AMAZON_GAMES, profileUserId },
        });
        if (!connection || connection.sourceUserId !== accountId) {
            throw new ProviderSyncError(
                "unavailable",
                `No Amazon Games connection found for account ${accountId}`,
            );
        }
        if (connection.authStatus === EConnectionAuthStatus.REAUTH_REQUIRED) {
            throw new ProviderSyncError(
                "reauth_required",
                "Amazon Games connection requires re-authentication",
            );
        }
        return connection;
    }

    private session(
        connectionId: number,
        credentials: PlaintextConnectionCredentials,
    ): AmazonSession {
        const serial = credentials.providerMetadata?.deviceSerial;
        if (typeof serial !== "string" || !serial.trim()) {
            throw new ProviderSyncError(
                "failed",
                `Missing Amazon Games device serial for connection ${connectionId}`,
            );
        }
        return { accessToken: credentials.accessToken, serial };
    }

    /**
     * Runs `work` only while the row is still this connected account and its stored refresh
     * token is the one this refresh read. Reconnection locks the same row before it replaces
     * credentials, so a reconnect during the provider call wins instead of being overwritten.
     */
    private async whileUnchanged(
        connectionId: number,
        accountId: string,
        refreshToken: string | null,
        work: (manager: EntityManager) => Promise<unknown>,
    ): Promise<void> {
        await this.connectionRepository.manager.transaction(async (manager) => {
            const row = await manager.findOne(UserConnection, {
                where: { id: connectionId },
                lock: { mode: "pessimistic_write" },
            });
            const stored = await this.credentialService.getCredentials(
                connectionId,
                manager,
            );
            if (
                !row ||
                row.sourceUserId !== accountId ||
                row.authStatus !== EConnectionAuthStatus.CONNECTED ||
                (stored?.refreshToken ?? null) !== refreshToken
            )
                throw new ProviderSyncError(
                    "unavailable",
                    "Amazon Games connection changed during refresh",
                );
            await work(manager);
        });
    }

    /** Access token and device serial from one stored credential generation. */
    public async getSession(
        profileUserId: string,
        accountId: string,
    ): Promise<AmazonSession> {
        const connection = await this.findConnection(profileUserId, accountId);
        const credentials = await this.credentialService.getCredentials(
            connection.id,
        );
        if (credentials && this.isFresh(credentials.expiresAt))
            return this.session(connection.id, credentials);

        const lockKey = `amazon-token-refresh-lock:${connection.id}`;
        const lockToken = randomUUID();
        if (!(await acquireTokenLock(this.queue, lockKey, lockToken))) {
            throw new ProviderSyncError(
                "unavailable",
                `Timeout acquiring Amazon Games token refresh lock for connection ${connection.id}`,
            );
        }

        let lockLost = false;
        const renewal = setInterval(() => {
            renewTokenLock(this.queue, lockKey, lockToken)
                .then((result) => {
                    if (result !== 1) lockLost = true;
                })
                .catch(() => {
                    lockLost = true;
                });
        }, TOKEN_LOCK_MS / 3);
        const assertLock = async () => {
            const redis = await this.queue.client;
            if (lockLost || (await redis.get(lockKey)) !== lockToken)
                throw new ProviderSyncError(
                    "unavailable",
                    "Amazon Games token refresh lock ownership lost",
                );
        };

        try {
            // Another caller may have refreshed while we waited for the lock.
            const latest = await this.connectionRepository.findOne({
                where: { id: connection.id },
            });
            if (
                !latest ||
                latest.sourceUserId !== accountId ||
                latest.authStatus !== EConnectionAuthStatus.CONNECTED
            )
                throw new ProviderSyncError(
                    "unavailable",
                    "Amazon Games connection changed during refresh",
                );
            const current = await this.credentialService.getCredentials(
                connection.id,
            );
            const requireReauth = async (message: string): Promise<never> => {
                await assertLock();
                await this.whileUnchanged(
                    connection.id,
                    accountId,
                    current?.refreshToken ?? null,
                    (manager) => markReauthRequired(manager, connection),
                );
                throw new ProviderSyncError("reauth_required", message);
            };
            if (!current)
                return await requireReauth("Missing Amazon Games credentials");
            if (this.isFresh(current.expiresAt))
                return this.session(connection.id, current);

            if (!current.refreshToken) {
                return await requireReauth(
                    "No refresh token available for Amazon Games connection",
                );
            }

            let token: AmazonRefreshedToken;
            try {
                token = await uncancellableProviderCall(
                    `amazongames:user:${accountId}`,
                    () => requestAmazonRefreshToken(current.refreshToken!),
                );
            } catch (err: any) {
                if (
                    err instanceof ProviderSyncError &&
                    err.outcome === "reauth_required"
                ) {
                    return await requireReauth(
                        "Amazon Games refresh token revoked or expired",
                    );
                }
                throw providerFailure("amazongames", err);
            }

            const refreshed = this.refreshedCredentials(token, current);
            const session = this.session(connection.id, refreshed);
            await assertLock();
            await this.whileUnchanged(
                connection.id,
                accountId,
                current.refreshToken,
                (manager) =>
                    this.credentialService.saveCredentials(
                        connection.id,
                        refreshed,
                        manager,
                    ),
            );
            return session;
        } finally {
            clearInterval(renewal);
            await releaseTokenLock(this.queue, lockKey, lockToken);
        }
    }
}
