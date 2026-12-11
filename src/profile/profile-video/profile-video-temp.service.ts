import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
    PROFILE_VIDEO_TEMP_MAX_AGE_MS,
    profileVideoTempRoot,
} from "./profile-video.constants";
import { ensureProfileVideoTempRoot } from "./profile-video.service";
import { RUNS_BACKGROUND_WORK } from "../../utils/app-role";
import type { OnModuleInit } from "@nestjs/common";

@Injectable()
export class ProfileVideoTempService implements OnModuleInit {
    private readonly logger = new Logger(ProfileVideoTempService.name);

    async onModuleInit() {
        await ensureProfileVideoTempRoot();
        if (RUNS_BACKGROUND_WORK) await this.sweep();
    }

    @Cron("0 * * * *")
    async sweep() {
        const cutoff = Date.now() - PROFILE_VIDEO_TEMP_MAX_AGE_MS;
        const entries = await readdir(profileVideoTempRoot(), {
            withFileTypes: true,
        }).catch(() => []);

        for (const entry of entries) {
            const path = join(profileVideoTempRoot(), entry.name);
            const details = await stat(path).catch(() => null);
            if (!details || details.mtimeMs >= cutoff) continue;

            await rm(path, { recursive: true, force: true }).catch((error) =>
                this.logger.warn(`Could not remove ${path}: ${error}`),
            );
        }
    }
}
