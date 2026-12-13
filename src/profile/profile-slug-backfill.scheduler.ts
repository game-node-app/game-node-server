import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { ProfileSlugBackfillService } from "./profile-slug-backfill.service";

@Injectable()
export class ProfileSlugBackfillScheduler {
    private readonly logger = new Logger(ProfileSlugBackfillScheduler.name);
    private running = false;

    constructor(private readonly backfillService: ProfileSlugBackfillService) {}

    @Cron("20 * * * *", { timeZone: "UTC" })
    async fillMissingSlugs(): Promise<void> {
        if (this.running) return;
        this.running = true;
        try {
            const filled = await this.backfillService.fillMissingSlugs();
            if (filled > 0) {
                this.logger.log(`Filled ${filled} missing profile slug(s).`);
            }
        } catch (error) {
            this.logger.error(
                `Profile slug backfill failed: ${
                    error instanceof Error ? error.message : String(error)
                }`,
            );
        } finally {
            this.running = false;
        }
    }
}
