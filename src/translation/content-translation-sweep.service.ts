import { InjectQueue } from "@nestjs/bullmq";
import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { Queue } from "bullmq";
import { DataSource } from "typeorm";
import { RUNS_BACKGROUND_WORK } from "../utils/app-role";
import {
    CONTENT_TRANSLATION_JOB_NAME,
    CONTENT_TRANSLATION_QUEUE,
} from "./content-translation-queue.service";
import { ContentTranslation } from "./entity/content-translation.entity";
import {
    ContentTranslationSourceType,
    TRANSLATION_SOURCES,
} from "./translation.registry";
import type { OnApplicationBootstrap } from "@nestjs/common";
import type { ContentTranslationJobData } from "./content-translation-queue.service";

const PAGE_SIZE = 500;

@Injectable()
export class ContentTranslationSweepService implements OnApplicationBootstrap {
    private readonly logger = new Logger(ContentTranslationSweepService.name);
    private running = false;

    constructor(
        private readonly dataSource: DataSource,
        @InjectQueue(CONTENT_TRANSLATION_QUEUE)
        private readonly queue: Queue<ContentTranslationJobData>,
    ) {}

    onApplicationBootstrap(): void {
        if (!RUNS_BACKGROUND_WORK) return;
        void this.sweep().catch((error) =>
            this.logger.error(error, "Content translation boot sweep failed"),
        );
    }

    /** 30 minutes after Workers AI's daily allowance resets. */
    @Cron("30 0 * * *", { timeZone: "UTC" })
    async sweep(): Promise<void> {
        if (this.running) return;
        this.running = true;
        try {
            for (const sourceType of Object.values(
                ContentTranslationSourceType,
            )) {
                try {
                    await this.enqueueMissing(sourceType);
                } catch (error) {
                    this.logger.error(
                        error,
                        `Content translation sweep for ${sourceType} failed`,
                    );
                }
            }
        } finally {
            this.running = false;
        }
    }

    private async enqueueMissing(
        sourceType: ContentTranslationSourceType,
    ): Promise<void> {
        const source = TRANSLATION_SOURCES[sourceType];
        const sourceMetadata = this.dataSource.getMetadata(source.entity);
        const translationMetadata =
            this.dataSource.getMetadata(ContentTranslation);
        const table = sourceMetadata.tableName;
        const idColumn = sourceMetadata.findColumnWithPropertyName(
            source.idColumn,
        )!.databaseName;
        const textColumn = sourceMetadata.findColumnWithPropertyName(
            source.textColumn,
        )!.databaseName;
        const fkColumn = translationMetadata.findColumnWithPropertyName(
            source.fkColumn,
        )!.databaseName;
        const translationTable = translationMetadata.tableName;
        const deletedColumn = sourceMetadata.deleteDateColumn?.databaseName;
        const live = deletedColumn
            ? `src.\`${deletedColumn}\` IS NULL`
            : "TRUE";
        const hasRows = `EXISTS (
                    SELECT 1 FROM \`${translationTable}\` t
                    WHERE t.\`${fkColumn}\` = src.\`${idColumn}\`
                )`;

        // Live text missing a fresh translation, or rows left behind by cleared or soft-deleted text
        // (the worker deletes those without calling the provider).
        const sql = `SELECT src.\`${idColumn}\` AS id
            FROM \`${table}\` src
            WHERE src.\`${idColumn}\` > ?
              AND (
                (
                    ${live}
                    AND src.\`${textColumn}\` IS NOT NULL
                    AND src.\`${textColumn}\` <> ''
                    AND (
                        NOT ${hasRows}
                        OR EXISTS (
                            SELECT 1 FROM \`${translationTable}\` t
                            WHERE t.\`${fkColumn}\` = src.\`${idColumn}\`
                              AND t.sourceChecksum <> SHA2(src.\`${textColumn}\`, 256)
                        )
                    )
                )
                OR (
                    (NOT (${live}) OR src.\`${textColumn}\` IS NULL OR src.\`${textColumn}\` = '')
                    AND ${hasRows}
                )
              )
            ORDER BY src.\`${idColumn}\` ASC
            LIMIT ?`;

        let cursor = "";
        for (;;) {
            const rows: { id: string }[] = await this.dataSource.query(sql, [
                cursor,
                PAGE_SIZE,
            ]);
            if (rows.length === 0) return;

            await this.queue.addBulk(
                rows.map(({ id }) => ({
                    name: CONTENT_TRANSLATION_JOB_NAME,
                    data: { sourceType, sourceId: id },
                })),
            );

            if (rows.length < PAGE_SIZE) return;
            cursor = rows[rows.length - 1].id;
        }
    }
}
