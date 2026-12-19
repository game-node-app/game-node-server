import { Injectable } from "@nestjs/common";
import { CacheInterceptor } from "@nestjs/cache-manager";
import type { Request } from "express";
import type { SessionContainer } from "../../auth/session.decorator";
import type { ExecutionContext } from "@nestjs/common";

/**
 * Custom implementation of CacheInterceptor's tracking that makes the cache user-specific. <br>
 * For most endpoints, you probably don't want to use this, unless the expected response should be user-specific.
 * e.g. in the recommendation system.
 */
@Injectable()
export class SessionAwareCacheInterceptor extends CacheInterceptor {
    protected async trackBy(
        context: ExecutionContext,
    ): Promise<string | undefined> {
        const request: Request & { session?: SessionContainer } = context
            .switchToHttp()
            .getRequest();
        const defaultTrackBy = await super.trackBy(context);
        if (request.session && defaultTrackBy) {
            const userId = request.session.getUserId();
            return `${userId}-${defaultTrackBy}`;
        }

        return defaultTrackBy ?? undefined;
    }
}
