import {
    ApiExtraModels,
    ApiProperty,
    ApiPropertyOptional,
    getSchemaPath,
} from "@nestjs/swagger";
import type { NotificationTarget } from "../notifications.types";

export class NotificationGameContextDto {
    @ApiProperty() id: number;
    @ApiProperty({ maxLength: 240 }) name: string;
    @ApiProperty({ nullable: true }) slug: string | null;
    @ApiProperty({ type: String, nullable: true }) coverUrl: string | null;
}

export class NotificationActivityContentDto {
    @ApiProperty({
        enum: [
            "post",
            "review",
            "collection_entry",
            "collection",
            "follow",
            "achievement",
            "platform_achievement",
        ],
    })
    type: string;
    @ApiProperty() id: string;
}

export class NotificationContentTargetDto {
    @ApiProperty({ enum: ["post", "review"] }) type: "post" | "review";
    @ApiProperty() id: string;
    @ApiPropertyOptional() focusId?: string;
}

export class NotificationCaptureTargetDto {
    @ApiProperty({ enum: ["capture"] }) type: "capture";
    @ApiProperty() id: string;
    @ApiPropertyOptional() focusId?: string;
}

export class NotificationActivityTargetDto {
    @ApiProperty({ enum: ["activity"] }) type: "activity";
    @ApiProperty() id: string;
    @ApiPropertyOptional() focusId?: string;
    @ApiProperty() activityType: string;
    @ApiPropertyOptional({ type: NotificationActivityContentDto })
    content?: NotificationActivityContentDto;
    @ApiPropertyOptional({ type: NotificationGameContextDto })
    game?: NotificationGameContextDto;
}

export class NotificationProfileTargetDto {
    @ApiProperty({ enum: ["profile"] }) type: "profile";
    @ApiProperty() id: string;
}

export class NotificationImporterTargetDto {
    @ApiProperty({ enum: ["importer"] }) type: "importer";
    @ApiProperty() id: string;
    @ApiProperty({
        enum: [
            "steam",
            "psn",
            "xbox",
            "epicgames",
            "nintendo",
            "gog",
            "amazongames",
            "retroachievements",
        ],
    })
    provider: string;
}

export class NotificationAchievementTargetDto {
    @ApiProperty({ enum: ["achievement"] }) type: "achievement";
    @ApiProperty({ description: "Achievement definition id" }) id: string;
    @ApiProperty() tier: number;
}

export class NotificationConnectionTargetDto {
    @ApiProperty({ enum: ["connection"] }) type: "connection";
    @ApiProperty() id: string;
    @ApiProperty({
        enum: [
            "steam",
            "psn",
            "xbox",
            "epicgames",
            "nintendo",
            "gog",
            "amazongames",
            "retroachievements",
        ],
    })
    provider: string;
}

export class NotificationAwardsTargetDto {
    @ApiProperty({ enum: ["awards"] }) type: "awards";
    @ApiProperty() eventId: number;
    @ApiProperty() year: number;
    @ApiProperty({ enum: ["nominations", "voting", "results"] })
    phase: string;
}

export class NotificationRecapTargetDto {
    @ApiProperty({ enum: ["recap"] }) type: "recap";
    @ApiProperty() userId: string;
    @ApiProperty() year: number;
}

export class NotificationGoalTargetDto {
    @ApiProperty({ enum: ["goal"] }) type: "goal";
    @ApiProperty() year: number;
}

export class NotificationGuildTargetDto {
    @ApiProperty({ enum: ["guild"] }) type: "guild";
    @ApiProperty() contractId: string;
}

export class NotificationGuildBountyTargetDto {
    @ApiProperty({ enum: ["guild"] }) type: "guild";
    @ApiProperty() bountyId: string;
}

export class NotificationTextPreviewDto {
    @ApiProperty({ maxLength: 240 }) text: string;
    @ApiPropertyOptional({
        enum: ["alert", "suspension", "ban", "content_removed"],
    })
    action?: string;
    @ApiPropertyOptional({
        description:
            "Whether the moderation outcome removed content, for moderation alerts",
    })
    contentRemoved?: boolean;
    @ApiPropertyOptional({ maxLength: 240 }) reason?: string;
    @ApiPropertyOptional({ description: "Goal target, for goal reminders" })
    target?: number;
    @ApiPropertyOptional({
        description: "Finished games so far, for goal reminders",
    })
    finished?: number;
    @ApiPropertyOptional({
        description:
            "Milestone identifier, for awards.milestone and recap.milestone",
    })
    milestone?: string;
    @ApiPropertyOptional({
        type: NotificationGameContextDto,
        description:
            "Game context, for guild.contract-ready and guild.contract-expiring",
    })
    game?: NotificationGameContextDto;
}

export class NotificationImportGameDto {
    @ApiProperty() id: number;
    @ApiProperty({ maxLength: 100 }) title: string;
}

export class NotificationImportPreviewDto {
    @ApiProperty({
        enum: [
            "steam",
            "psn",
            "xbox",
            "epicgames",
            "nintendo",
            "gog",
            "amazongames",
            "retroachievements",
        ],
    })
    provider: string;
    @ApiProperty() gameCount: number;
    @ApiProperty() importedCount: number;
    @ApiProperty() skippedCount: number;
    @ApiProperty() failedCount: number;
    @ApiProperty({ type: [NotificationImportGameDto], maxItems: 3 })
    gameSample: NotificationImportGameDto[];
}

export class NotificationAvatarDto {
    @ApiProperty() id: number;
    @ApiProperty() filename: string;
    @ApiProperty() extension: string;
}

export class NotificationActorDto {
    @ApiProperty()
    userId: string;

    @ApiProperty()
    username: string;

    @ApiProperty({ nullable: true, type: NotificationAvatarDto })
    avatar?: {
        id: number;
        filename: string;
        extension: string;
    } | null;

    @ApiPropertyOptional()
    isFollowedByRecipient?: boolean;
}

@ApiExtraModels(
    NotificationContentTargetDto,
    NotificationCaptureTargetDto,
    NotificationActivityTargetDto,
    NotificationProfileTargetDto,
    NotificationImporterTargetDto,
    NotificationAchievementTargetDto,
    NotificationConnectionTargetDto,
    NotificationAwardsTargetDto,
    NotificationRecapTargetDto,
    NotificationGoalTargetDto,
    NotificationGuildTargetDto,
    NotificationGuildBountyTargetDto,
    NotificationTextPreviewDto,
    NotificationImportPreviewDto,
)
export class NotificationInboxItemDto {
    @ApiProperty()
    id: number;

    @ApiProperty()
    type: string;

    @ApiProperty({ type: [NotificationActorDto] })
    actors: NotificationActorDto[];

    @ApiProperty({
        nullable: true,
        oneOf: [NotificationTextPreviewDto, NotificationImportPreviewDto].map(
            (type) => ({ $ref: getSchemaPath(type) }),
        ),
    })
    preview: Record<string, any> | null;

    @ApiProperty({
        nullable: true,
        oneOf: [
            NotificationContentTargetDto,
            NotificationCaptureTargetDto,
            NotificationActivityTargetDto,
            NotificationProfileTargetDto,
            NotificationImporterTargetDto,
            NotificationAchievementTargetDto,
            NotificationConnectionTargetDto,
            NotificationAwardsTargetDto,
            NotificationRecapTargetDto,
            NotificationGoalTargetDto,
            NotificationGuildTargetDto,
            NotificationGuildBountyTargetDto,
        ].map((type) => ({ $ref: getSchemaPath(type) })),
    })
    target: NotificationTarget | null;

    @ApiProperty()
    eventCount: number;

    @ApiProperty()
    actorCount: number;

    @ApiProperty()
    lastEventAt: Date;

    @ApiProperty()
    version: number;

    @ApiProperty()
    readVersion: number;
}

export class NotificationsPaginationDto {
    @ApiProperty({ nullable: true })
    nextCursor: string | null;

    @ApiProperty()
    hasMore: boolean;
}

export class NotificationsResponseDto {
    @ApiProperty({ type: [NotificationInboxItemDto] })
    data: NotificationInboxItemDto[];

    @ApiProperty({ type: NotificationsPaginationDto })
    pagination: NotificationsPaginationDto;

    @ApiProperty()
    unreadCount: number;
}
