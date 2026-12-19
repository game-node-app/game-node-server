import { HttpException, HttpStatus, Injectable } from "@nestjs/common";
import { DataSource, EntityMetadata } from "typeorm";
import { CapturesAlbumsService } from "../captures/captures-albums.service";
import { CapturesService } from "../captures/captures.service";
import { CollectionsService } from "../collections/collections.service";
import { CommentSourceType } from "../comment/comment.constants";
import { CommentService } from "../comment/comment.service";
import {
    FindTranslationsRequestDto,
    TranslationResponseDto,
} from "./dto/find-translations.dto";
import { ContentTranslation } from "./entity/content-translation.entity";
import {
    ContentTranslationSourceType,
    TRANSLATION_SOURCES,
} from "./translation.registry";

function columnName(metadata: EntityMetadata, property: string): string {
    const column = metadata.findColumnWithPropertyName(property);
    if (!column) {
        throw new Error(
            `Missing column ${metadata.tableName}.${property} in the translation registry`,
        );
    }
    return column.databaseName;
}

@Injectable()
export class TranslationReadService {
    constructor(
        private readonly dataSource: DataSource,
        private readonly collectionsService: CollectionsService,
        private readonly capturesService: CapturesService,
        private readonly capturesAlbumsService: CapturesAlbumsService,
        private readonly commentService: CommentService,
    ) {}

    async findTranslations(
        viewerId: string | undefined,
        dto: FindTranslationsRequestDto,
    ): Promise<TranslationResponseDto[]> {
        let sourceIds = dto.sourceIds;
        if (
            dto.sourceType ===
            ContentTranslationSourceType.COLLECTION_DESCRIPTION
        ) {
            const visible = await Promise.all(
                sourceIds.map((id) =>
                    this.collectionsService
                        .findOneByIdWithPermissions(viewerId, id)
                        .then(
                            () => true,
                            (error) => {
                                // Hidden and missing collections are both a 404; anything else is a real failure.
                                if (
                                    error instanceof HttpException &&
                                    error.getStatus() === HttpStatus.NOT_FOUND
                                )
                                    return false;
                                throw error;
                            },
                        ),
                ),
            );
            sourceIds = sourceIds.filter((_, index) => visible[index]);
        }

        switch (dto.sourceType) {
            case ContentTranslationSourceType.CAPTURE_CAPTION:
                sourceIds = await this.capturesService.filterVisibleCaptureIds(
                    viewerId,
                    sourceIds,
                );
                break;
            case ContentTranslationSourceType.CAPTURE_COMMENT:
                sourceIds = await this.capturesService.filterVisibleCommentIds(
                    viewerId,
                    sourceIds,
                );
                break;
            case ContentTranslationSourceType.CAPTURE_ALBUM_INTRO:
                sourceIds =
                    await this.capturesAlbumsService.filterVisibleAlbumIds(
                        viewerId,
                        sourceIds,
                    );
                break;
            case ContentTranslationSourceType.CAPTURE_ALBUM_ITEM_NARRATIVE:
                sourceIds =
                    await this.capturesAlbumsService.filterVisibleAlbumItemIds(
                        viewerId,
                        sourceIds,
                    );
                break;
            case ContentTranslationSourceType.ACTIVITY_COMMENT:
                sourceIds = await this.commentService.filterVisibleCommentIds(
                    CommentSourceType.ACTIVITY,
                    viewerId,
                    sourceIds,
                );
                break;
            case ContentTranslationSourceType.POST_COMMENT:
                sourceIds = await this.commentService.filterVisibleCommentIds(
                    CommentSourceType.POST,
                    viewerId,
                    sourceIds,
                );
                break;
        }
        if (!sourceIds.length) return [];

        const source = TRANSLATION_SOURCES[dto.sourceType];
        const sourceMetadata = this.dataSource.getMetadata(source.entity);
        const translationMetadata =
            this.dataSource.getMetadata(ContentTranslation);
        // Table and column names come from the registry and entity metadata, never the request.
        const sourceTable = sourceMetadata.tableName;
        const sourceId = columnName(sourceMetadata, source.idColumn);
        const sourceText = columnName(sourceMetadata, source.textColumn);
        const translationTable = translationMetadata.tableName;
        const fkColumn = columnName(translationMetadata, source.fkColumn);
        const deletedColumn = sourceMetadata.deleteDateColumn?.databaseName;

        return this.dataSource.query(
            `SELECT t.\`${fkColumn}\` AS sourceId, t.sourceLanguage, t.targetLocale, t.content
            FROM \`${translationTable}\` t
            INNER JOIN \`${sourceTable}\` src ON src.\`${sourceId}\` = t.\`${fkColumn}\`
            WHERE t.\`${fkColumn}\` IN (?) AND t.targetLocale = ?
                AND t.failedAt IS NULL
                AND t.sourceChecksum = SHA2(src.\`${sourceText}\`, 256)
                ${deletedColumn ? `AND src.\`${deletedColumn}\` IS NULL` : ""}`,
            [sourceIds, dto.targetLocale],
        );
    }
}
