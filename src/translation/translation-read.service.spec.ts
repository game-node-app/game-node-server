import { DataSource } from "typeorm";
import { CommentService } from "../comment/comment.service";
import { LibraryAccessService } from "../libraries/library-access.service";
import { LibraryVisibility } from "../libraries/library-visibility.constants";
import { TranslationReadService } from "./translation-read.service";
import { ContentTranslationSourceType } from "./translation.registry";

function fakeMetadata(tableName: string, fkColumn: string) {
    return {
        tableName,
        deleteDateColumn: undefined,
        findColumnWithPropertyName: (property: string) => ({
            databaseName: property === fkColumn ? fkColumn : property,
        }),
    };
}

function makeHarness() {
    const query = jest.fn();
    const dataSource = {
        query,
        getMetadata: jest.fn((entity: { name?: string }) => {
            if (entity?.name === "ContentTranslation") {
                return fakeMetadata("content_translation", "id");
            }
            if (entity?.name === "ActivityComment") {
                return fakeMetadata("activity_comment", "activityCommentId");
            }
            if (entity?.name === "PostComment") {
                return fakeMetadata("post_comment", "postCommentId");
            }
            return fakeMetadata("unknown", "id");
        }),
    };
    const libraryAccess = {
        resolve: jest.fn(),
        hiddenGameIdsForViewer: jest.fn(),
    };
    const commentService = new CommentService(
        dataSource as unknown as DataSource,
        libraryAccess as unknown as LibraryAccessService,
        { enqueue: jest.fn() } as any,
    );
    const service = new TranslationReadService(
        dataSource as unknown as DataSource,
        {} as any,
        {} as any,
        {} as any,
        commentService,
    );

    return { service, query, libraryAccess };
}

describe("TranslationReadService comment visibility", () => {
    it("hides translations of activity comments on hidden activities from unauthorized viewers and returns them to followers", async () => {
        const { service, query } = makeHarness();
        const activityRows = [
            {
                commentId: "c-public",
                profileUserId: "owner-1",
                postId: null,
                visiblePostId: null,
                collectionId: null,
                collectionIsPublic: null,
                collectionLibraryUserId: null,
                collectionLibraryVisibility: null,
                collectionEntryId: "entry-public",
                entryLibraryUserId: "owner-1",
                entryVisibility: LibraryVisibility.Public,
                entryLibraryVisibility: LibraryVisibility.Public,
                obtainedGameAchievementActivityId: null,
                achievementGameId: null,
                achievementLibraryVisibility: null,
                achievementEntryVisibility: null,
            },
            {
                commentId: "c-followers",
                profileUserId: "owner-1",
                postId: null,
                visiblePostId: null,
                collectionId: null,
                collectionIsPublic: null,
                collectionLibraryUserId: null,
                collectionLibraryVisibility: null,
                collectionEntryId: "entry-followers",
                entryLibraryUserId: "owner-1",
                entryVisibility: LibraryVisibility.Followers,
                entryLibraryVisibility: LibraryVisibility.Public,
                obtainedGameAchievementActivityId: null,
                achievementGameId: null,
                achievementLibraryVisibility: null,
                achievementEntryVisibility: null,
            },
            {
                commentId: "c-private",
                profileUserId: "owner-1",
                postId: null,
                visiblePostId: null,
                collectionId: "col-private",
                collectionIsPublic: 0,
                collectionLibraryUserId: "owner-1",
                collectionLibraryVisibility: LibraryVisibility.Public,
                collectionEntryId: null,
                entryLibraryUserId: null,
                entryVisibility: null,
                entryLibraryVisibility: null,
                obtainedGameAchievementActivityId: null,
                achievementGameId: null,
                achievementLibraryVisibility: null,
                achievementEntryVisibility: null,
            },
        ];

        query
            .mockResolvedValueOnce(activityRows)
            .mockResolvedValueOnce([
                {
                    sourceId: "c-public",
                    sourceLanguage: "pt-BR",
                    targetLocale: "en",
                    content: "Public comment",
                },
            ])
            .mockResolvedValueOnce(activityRows)
            .mockResolvedValueOnce([{ followedUserId: "owner-1" }])
            .mockResolvedValueOnce([
                {
                    sourceId: "c-public",
                    sourceLanguage: "pt-BR",
                    targetLocale: "en",
                    content: "Public comment",
                },
                {
                    sourceId: "c-followers",
                    sourceLanguage: "pt-BR",
                    targetLocale: "en",
                    content: "Followers comment",
                },
            ]);

        const dto = {
            sourceType: ContentTranslationSourceType.ACTIVITY_COMMENT,
            sourceIds: ["c-public", "c-followers", "c-private"],
            targetLocale: "en" as const,
        };

        const guestResult = await service.findTranslations(undefined, dto);
        expect(guestResult.map((row) => row.sourceId)).toEqual(["c-public"]);
        expect(query).toHaveBeenNthCalledWith(
            2,
            expect.stringContaining("FROM `content_translation`"),
            [["c-public"], "en"],
        );

        const followerResult = await service.findTranslations(
            "follower-1",
            dto,
        );
        expect(followerResult.map((row) => row.sourceId)).toEqual([
            "c-public",
            "c-followers",
        ]);
        expect(query).toHaveBeenNthCalledWith(
            5,
            expect.stringContaining("FROM `content_translation`"),
            [["c-public", "c-followers"], "en"],
        );
    });

    it("omits translations of post comments when the parent post is soft-deleted", async () => {
        const { service, query } = makeHarness();
        query.mockResolvedValueOnce([]);

        await expect(
            service.findTranslations(undefined, {
                sourceType: ContentTranslationSourceType.POST_COMMENT,
                sourceIds: ["c-deleted-post"],
                targetLocale: "en",
            }),
        ).resolves.toEqual([]);
        expect(query).toHaveBeenCalledTimes(1);
    });
});
