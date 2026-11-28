import { HttpException, Logger } from "@nestjs/common";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { EntityNotFoundError } from "typeorm";
import type { AuthService } from "../auth/auth.service";

const logger = new Logger("McpTools");

export const ok = (data: object): CallToolResult => ({
    content: [{ type: "text", text: JSON.stringify(data) }],
    structuredContent: data as Record<string, unknown>,
});

export const fail = (message: string, data?: object): CallToolResult => ({
    isError: true,
    content: [
        {
            type: "text",
            text: data ? `${message}\n${JSON.stringify(data)}` : message,
        },
    ],
});

// Strings too: @Cacheable results come back from JSON.
export const dateOrNull = (date?: Date | string | null) =>
    date ? new Date(date).toISOString() : null;

// IGDB stores protocol-relative thumbnail URLs.
export const coverUrl = (url?: string) => {
    if (!url) return null;
    const big = url.replace("t_thumb", "t_cover_big");
    return big.startsWith("//") ? `https:${big}` : big;
};

/**
 * Turns the services' own HTTP errors (403 foreign collection, 404 missing entry, ...) into tool errors.
 */
export async function run(
    action: () => Promise<CallToolResult>,
    onNotFound?: string,
): Promise<CallToolResult> {
    try {
        return await action();
    } catch (error) {
        if (error instanceof EntityNotFoundError) {
            return fail(onNotFound ?? "Not found.");
        }
        if (error instanceof HttpException && error.getStatus() < 500) {
            return fail(
                error.getStatus() === 404 && onNotFound
                    ? onNotFound
                    : error.message,
            );
        }
        logger.error(error);
        throw error;
    }
}

/**
 * Covers access tokens that outlive a lockout (up to 1h).
 * Returns an error result when the write must not happen.
 */
export async function assertCanWrite(
    authService: Pick<AuthService, "getLockoutStates">,
    userId: string,
): Promise<CallToolResult | undefined> {
    const state = (await authService.getLockoutStates([userId])).get(userId);
    if (state?.isBanned || state?.isSuspended) {
        return fail(
            "Your GameNode account is restricted (suspended or banned), so this action is not allowed.",
        );
    }
}
