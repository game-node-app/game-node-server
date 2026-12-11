import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import {
    Controller,
    Get,
    Headers,
    Param,
    Query,
    Res,
    StreamableFile,
    UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import { AuthGuard } from "../auth/auth.guard";
import { Public } from "../auth/public.decorator";
import { Session } from "../auth/session.decorator";
import { JournalService } from "./journal.service";
import { ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { JournalPlayLogService } from "./journal-play-log.service";
import { JournalHeatmapService } from "./journal-heatmap.service";
import { JournalAchievementsService } from "./journal-achievements.service";
import { GetJournalOverviewQueryDto } from "./dto/get-journal-overview.dto";
import { GetObtainedAchievementsJournalResponseDto } from "./dto/get-obtained-achievements-journal.dto";
import { seconds, Throttle } from "@nestjs/throttler";
import { LibraryAccessService } from "../libraries/library-access.service";
import type { SessionContainer } from "../auth/session.decorator";

const gunzipAsync = promisify(gunzip);

function acceptsGzip(header: string | undefined): boolean {
    if (!header) return false;
    return header.split(",").some((part) => {
        const [encoding, ...params] = part.trim().toLowerCase().split(";");
        if (encoding.trim() !== "gzip") return false;
        const q = params.find((p) => p.trim().startsWith("q="));
        return !q || Number.parseFloat(q.split("=")[1]) > 0;
    });
}

@Controller("journal")
@ApiTags("journal")
@UseGuards(AuthGuard)
export class JournalController {
    constructor(
        private readonly journalService: JournalService,
        private readonly journalPlaylogService: JournalPlayLogService,
        private readonly journalHeatmapService: JournalHeatmapService,
        private readonly journalAchievementsService: JournalAchievementsService,
        private readonly libraryAccessService: LibraryAccessService,
    ) {}

    @Get("overview/:userId")
    @Public()
    public async getJournalOverview(
        @Session() session: SessionContainer | undefined,
        @Param("userId") userId: string,
        @Query() dto: GetJournalOverviewQueryDto,
    ) {
        return this.journalService.getOverview(
            session?.getUserId(),
            userId,
            dto?.year,
        );
    }

    @Get("playlog/:userId/:gameId")
    @Public()
    public async getJournalPlaylog(
        @Session() session: SessionContainer | undefined,
        @Param("userId") userId: string,
        @Param("gameId") gameId: number,
    ) {
        return this.journalPlaylogService.getPlaylog(
            userId,
            gameId,
            session?.getUserId(),
        );
    }

    @Get("heatmap/:userId")
    @Public()
    public async getHeatmap(
        @Session() session: SessionContainer | undefined,
        @Param("userId") targetUserId: string,
    ) {
        return this.journalHeatmapService.buildHeatmap(
            session?.getUserId(),
            targetUserId,
        );
    }

    @Get("achievements/:userId")
    @Public()
    @ApiOkResponse({ type: GetObtainedAchievementsJournalResponseDto })
    // A cold build is expensive, so one client can't walk through many profiles.
    @Throttle({ default: { limit: 10, ttl: seconds(60) } })
    public async getObtainedAchievementsJournal(
        @Session() session: SessionContainer | undefined,
        @Param("userId") userId: string,
        @Headers("accept-encoding") acceptEncoding: string | undefined,
        @Res({ passthrough: true }) res: Response,
    ) {
        const hidden = await this.libraryAccessService.hiddenGameIdsForViewer(
            session?.getUserId(),
            userId,
        );
        if (hidden == null) return { years: [] };
        const gz =
            await this.journalAchievementsService.buildObtainedAchievementsJournalGzip(
                userId,
                hidden,
            );
        res.vary("Accept-Encoding");
        if (acceptsGzip(acceptEncoding)) {
            res.setHeader("Content-Encoding", "gzip");
            return new StreamableFile(gz, {
                type: "application/json; charset=utf-8",
                length: gz.length,
            });
        }
        const json = await gunzipAsync(gz);
        return new StreamableFile(json, {
            type: "application/json; charset=utf-8",
            length: json.length,
        });
    }
}
