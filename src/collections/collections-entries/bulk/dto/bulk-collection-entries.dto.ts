import {
    ApiExtraModels,
    ApiProperty,
    ApiPropertyOptional,
} from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
    IsArray,
    IsBoolean,
    IsDefined,
    IsEnum,
    IsIn,
    IsObject,
    IsOptional,
    IsString,
    ValidateBy,
    ValidateNested,
} from "class-validator";
import {
    MaxListSize,
    MAX_REQUEST_LIST_SIZE,
} from "../../../../utils/request-bounds";
import { LibraryVisibility } from "../../../../libraries/library-visibility.constants";
import { CollectionEntryStatus } from "../../collections-entries.constants";
import { FindCollectionEntriesDto } from "../../dto/find-collection-entries.dto";

/** Explicit ids per request, from the spec. */
export const BULK_ENTRY_ID_LIMIT = 1000;

export const BULK_ACTION_TYPES = [
    "status",
    "collections",
    "favorite",
    "visibility",
    "remove",
] as const;

export type BulkCollectionEntriesActionType =
    (typeof BULK_ACTION_TYPES)[number];

export class BulkCollectionEntriesActionDto {
    @ApiProperty({ enum: BULK_ACTION_TYPES })
    @IsIn(BULK_ACTION_TYPES)
    type: BulkCollectionEntriesActionType;
}

export class BulkStatusActionDto extends BulkCollectionEntriesActionDto {
    declare type: "status";
    @ApiProperty({ enum: CollectionEntryStatus })
    @IsEnum(CollectionEntryStatus)
    status: CollectionEntryStatus;
}

export class BulkCollectionsActionDto extends BulkCollectionEntriesActionDto {
    declare type: "collections";
    @ApiPropertyOptional({ type: [String], maxItems: MAX_REQUEST_LIST_SIZE })
    @IsOptional()
    @IsArray()
    @IsString({ each: true })
    @MaxListSize()
    addCollectionIds?: string[];
    @ApiPropertyOptional({ type: [String], maxItems: MAX_REQUEST_LIST_SIZE })
    @IsOptional()
    @IsArray()
    @IsString({ each: true })
    @MaxListSize()
    removeCollectionIds?: string[];
}

export class BulkFavoriteActionDto extends BulkCollectionEntriesActionDto {
    declare type: "favorite";
    @ApiProperty()
    @IsBoolean()
    isFavorite: boolean;
}

export class BulkVisibilityActionDto extends BulkCollectionEntriesActionDto {
    declare type: "visibility";
    @ApiProperty({ enum: LibraryVisibility })
    @IsEnum(LibraryVisibility)
    visibility: LibraryVisibility;
}

export class BulkRemoveActionDto extends BulkCollectionEntriesActionDto {
    declare type: "remove";
}

export type BulkCollectionEntriesAction =
    | BulkStatusActionDto
    | BulkCollectionsActionDto
    | BulkFavoriteActionDto
    | BulkVisibilityActionDto
    | BulkRemoveActionDto;

@ApiExtraModels(
    BulkStatusActionDto,
    BulkCollectionsActionDto,
    BulkFavoriteActionDto,
    BulkVisibilityActionDto,
    BulkRemoveActionDto,
)
export class BulkCollectionEntriesDto {
    @ApiPropertyOptional({
        type: [String],
        maxItems: BULK_ENTRY_ID_LIMIT,
        description: "Entries to change. Send with either entryIds or filters.",
    })
    @IsOptional()
    @IsArray()
    @IsString({ each: true })
    @MaxListSize(BULK_ENTRY_ID_LIMIT)
    entryIds?: string[];

    @ApiPropertyOptional({
        type: FindCollectionEntriesDto,
        description:
            "Listing filters selecting the owner's entries. Send with either entryIds or filters.",
    })
    @IsOptional()
    @IsObject()
    @ValidateNested()
    @Type(() => FindCollectionEntriesDto)
    filters?: FindCollectionEntriesDto;

    @ApiProperty({
        oneOf: [
            { $ref: "#/components/schemas/BulkStatusActionDto" },
            { $ref: "#/components/schemas/BulkCollectionsActionDto" },
            { $ref: "#/components/schemas/BulkFavoriteActionDto" },
            { $ref: "#/components/schemas/BulkVisibilityActionDto" },
            { $ref: "#/components/schemas/BulkRemoveActionDto" },
        ],
    })
    // Validated as a whole: the selection fields must come in exactly one form.
    @ValidateBy({
        name: "exactlyOneBulkSelection",
        validator: {
            validate: (_value, args) => {
                const dto = args?.object as BulkCollectionEntriesDto;
                return (
                    (dto.entryIds !== undefined) !== (dto.filters !== undefined)
                );
            },
            defaultMessage: () =>
                "Send either entryIds or filters, but not both",
        },
    })
    @IsDefined()
    @ValidateNested()
    @Type(() => BulkCollectionEntriesActionDto, {
        discriminator: {
            property: "type",
            subTypes: [
                { name: "status", value: BulkStatusActionDto },
                { name: "collections", value: BulkCollectionsActionDto },
                { name: "favorite", value: BulkFavoriteActionDto },
                { name: "visibility", value: BulkVisibilityActionDto },
                { name: "remove", value: BulkRemoveActionDto },
            ],
        },
        keepDiscriminatorProperty: true,
    })
    action: BulkCollectionEntriesAction;
}

export class BulkCollectionEntriesResponseDto {
    @ApiProperty({ description: "Entries actually changed by the request." })
    changed: number;
}
