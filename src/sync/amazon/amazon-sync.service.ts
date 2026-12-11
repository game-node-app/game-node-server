import { Injectable } from "@nestjs/common";
import axios from "axios";
import {
    AMAZON_ENTITLEMENTS_CLIENT_ID,
    AMAZON_ENTITLEMENTS_HEADERS,
    AMAZON_ENTITLEMENTS_KEY_ID,
    AMAZON_ENTITLEMENTS_MAX_RESULTS,
    AMAZON_ENTITLEMENTS_URL,
    amazonHardwareHash,
    parseAmazonEntitlementPage,
} from "./amazon-protocol";
import {
    cancellableProviderCall,
    PlayerLibrarySnapshot,
} from "../player-sync-attempt";
import { ProviderSyncError } from "../provider-sync.error";
import type { AmazonEntitlement } from "./amazon-sync.types";
import { AmazonSyncAuthService } from "./auth/amazon-sync-auth.service";

// 200 pages x 50 entitlements is far above any evidenced account size.
const MAX_PAGES = 200;

@Injectable()
export class AmazonSyncService {
    constructor(private readonly authService: AmazonSyncAuthService) {}

    private async getPage(
        accountId: string,
        accessToken: string,
        serial: string,
        nextToken?: string,
    ) {
        return cancellableProviderCall(
            `amazongames:user:${accountId}`,
            async (signal) => {
                const { data } = await axios.post<unknown>(
                    AMAZON_ENTITLEMENTS_URL,
                    {
                        Operation: "GetEntitlements",
                        clientId: AMAZON_ENTITLEMENTS_CLIENT_ID,
                        syncPoint: null,
                        nextToken: nextToken ?? null,
                        maxResults: AMAZON_ENTITLEMENTS_MAX_RESULTS,
                        productIdFilter: null,
                        keyId: AMAZON_ENTITLEMENTS_KEY_ID,
                        hardwareHash: amazonHardwareHash(serial),
                    },
                    {
                        headers: {
                            "x-amzn-token": accessToken,
                            ...AMAZON_ENTITLEMENTS_HEADERS,
                        },
                        timeout: 30_000,
                        signal,
                        maxRedirects: 0,
                    },
                );
                return data;
            },
        );
    }

    @PlayerLibrarySnapshot()
    public async getLibraryItems(
        profileUserId: string,
        accountId: string,
    ): Promise<AmazonEntitlement[]> {
        const { accessToken, serial } = await this.authService.getSession(
            profileUserId,
            accountId,
        );
        const entitlements = new Map<string, AmazonEntitlement>();
        const cursors = new Set<string>();
        let cursor: string | undefined;
        let pages = 0;
        do {
            if (pages === MAX_PAGES)
                throw new ProviderSyncError(
                    "incomplete",
                    "Amazon entitlement page limit reached",
                );
            pages++;
            const page = parseAmazonEntitlementPage(
                await this.getPage(accountId, accessToken, serial, cursor),
            );
            for (const entitlement of page.entitlements) {
                const existing = entitlements.get(entitlement.productId);
                // A duplicate without a title must not hide one that has it.
                if (!existing || (!existing.title && entitlement.title))
                    entitlements.set(entitlement.productId, entitlement);
            }
            const next = page.nextToken;
            if (next) {
                if (cursors.has(next))
                    throw new ProviderSyncError(
                        "incomplete",
                        "Invalid Amazon entitlement continuation",
                    );
                cursors.add(next);
            }
            cursor = next;
        } while (cursor);
        return [...entitlements.values()];
    }
}
