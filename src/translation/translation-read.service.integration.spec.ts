import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { Queue } from "bullmq";
import { DataSource } from "typeorm";
import { testEnvironment } from "../../test/igdb/helpers/test-environment";
import {
    createLibraryAccessService,
    createNotificationTestDataSource,
} from "../../test/notifications/notification-test-harness";
import { CollectionsService } from "../collections/collections.service";
import { Collection } from "../collections/entities/collection.entity";
import { CommentService } from "../comment/comment.service";
import { CapturesAlbumsService } from "../captures/captures-albums.service";
import { CapturesService } from "../captures/captures.service";
import { CapturesHydrationHelper } from "../captures/captures-hydration.util";
import { CaptureVisibility } from "../captures/captures.constants";
import { CaptureAlbumItem } from "../captures/entities/capture-album-item.entity";
import { CaptureAlbum } from "../captures/entities/capture-album.entity";
import { CaptureComment } from "../captures/entities/capture-comment.entity";
import { Capture } from "../captures/entities/capture.entity";
import { UserFollow } from "../follow/entity/user-follow.entity";
import { CONTENT_TRANSLATION_QUEUE } from "./content-translation-queue.service";
import {
    FindTranslationsRequestDto,
    TranslationResponseDto,
} from "./dto/find-translations.dto";
import { TranslationReadService } from "./translation-read.service";
import { ContentTranslationSourceType } from "./translation.registry";
import { sha256Hex } from "./translation.text";
import type { SupportedLocale } from "./translation.registry";

const strictValidation = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
});

describe("TranslationReadService (MySQL)", () => {
    let dataSource: DataSource;
    let service: TranslationReadService;
    let queue: Queue;
    const enqueue = jest.fn();
    const profileIds: string[] = [];

    beforeAll(async () => {
        dataSource = await createNotificationTestDataSource();
        const libraryAccessService = createLibraryAccessService(dataSource);
        const collectionsService = new CollectionsService(
            dataSource.getRepository(Collection),
            {} as any,
            undefined,
            libraryAccessService,
            { enqueue } as any,
        );
        const billingStub = {
            isSupporter: async () => false,
            findSupporterUserIdsIn: async () => new Set<string>(),
        };
        const capturesService = new CapturesService(
            dataSource.getRepository(Capture),
            undefined as any,
            undefined as any,
            dataSource.getRepository(CaptureComment),
            undefined as any,
            undefined as any,
            undefined as any,
            dataSource.getRepository(CaptureAlbum),
            dataSource.getRepository(CaptureAlbumItem),
            undefined as any,
            undefined as any,
            undefined as any,
            undefined as any,
            dataSource.getRepository(UserFollow),
            undefined as any,
            undefined as any,
            dataSource,
            undefined as any,
            undefined as any,
            undefined as any,
            billingStub as any,
            { enqueue } as any,
            undefined as any,
        );
        const capturesAlbumsService = new CapturesAlbumsService(
            dataSource.getRepository(CaptureAlbum),
            dataSource.getRepository(CaptureAlbumItem),
            dataSource.getRepository(Capture),
            new CapturesHydrationHelper(dataSource, billingStub as any),
            billingStub as any,
            { enqueue } as any,
        );
        const commentService = new CommentService(
            dataSource,
            libraryAccessService,
            { enqueue } as any,
        );
        service = new TranslationReadService(
            dataSource,
            collectionsService,
            capturesService,
            capturesAlbumsService,
            commentService,
        );
        queue = new Queue(CONTENT_TRANSLATION_QUEUE, {
            connection: testEnvironment(process.env).redis,
        });
        await queue.obliterate({ force: true });
    });

    afterAll(async () => {
        await queue?.obliterate({ force: true });
        await queue?.close();
        if (dataSource?.isInitialized) {
            if (profileIds.length) {
                const placeholders = profileIds.map(() => "?").join(", ");
                await dataSource.query(
                    `DELETE FROM \`library\` WHERE \`userId\` IN (${placeholders})`,
                    profileIds,
                );
                await dataSource.query(
                    `DELETE FROM \`profile\` WHERE \`userId\` IN (${placeholders})`,
                    profileIds,
                );
            }
            await dataSource.destroy();
        }
    });

    async function createProfile() {
        const userId = randomUUID();
        profileIds.push(userId);
        await dataSource.query(
            "INSERT INTO `profile` (`userId`, `username`) VALUES (?, ?)",
            [userId, `tr_${userId.slice(0, 12)}`],
        );
        return userId;
    }

    async function setBio(userId: string, bio: string) {
        await dataSource.query(
            "UPDATE `profile` SET `bio` = ? WHERE `userId` = ?",
            [bio, userId],
        );
    }

    async function storeTranslation(
        sourceType: ContentTranslationSourceType,
        fkColumn: string,
        sourceId: string,
        sourceText: string,
        targetLocale: SupportedLocale,
        content: string,
    ) {
        await dataSource.query(
            `INSERT INTO \`content_translation\`
                (\`id\`, \`sourceType\`, \`${fkColumn}\`, \`targetLocale\`, \`sourceLanguage\`, \`sourceChecksum\`, \`content\`, \`model\`)
            VALUES (?, ?, ?, ?, 'pt-BR', ?, ?, 'test-model')`,
            [
                randomUUID(),
                sourceType,
                sourceId,
                targetLocale,
                sha256Hex(sourceText),
                content,
            ],
        );
    }

    function find(
        sourceType: ContentTranslationSourceType,
        sourceIds: string[],
        targetLocale: SupportedLocale,
    ): Promise<TranslationResponseDto[]> {
        return service.findTranslations(undefined, {
            sourceType,
            sourceIds,
            targetLocale,
        });
    }

    async function createCapture(
        ownerId: string,
        visibility: CaptureVisibility,
        caption: string | null,
    ) {
        const id = randomUUID();
        await dataSource.query(
            `INSERT INTO \`capture\`
                (\`id\`, \`profileUserId\`, \`storageKey\`, \`originalFormat\`, \`mimeType\`,
                 \`sizeBytes\`, \`width\`, \`height\`, \`moments\`, \`palette\`, \`visibility\`, \`caption\`)
            VALUES (?, ?, ?, 'PNG', 'image/webp', 1024, 100, 100, '[]', '["#ffffff"]', ?, ?)`,
            [id, ownerId, `${id}.webp`, visibility, caption],
        );
        return id;
    }

    async function createComment(
        captureId: string,
        authorId: string,
        content: string,
    ) {
        const id = randomUUID();
        await dataSource.query(
            "INSERT INTO `capture_comment` (`id`, `captureId`, `profileUserId`, `content`) VALUES (?, ?, ?, ?)",
            [id, captureId, authorId, content],
        );
        return id;
    }

    async function createAlbum(
        ownerId: string,
        visibility: CaptureVisibility,
        intro: string | null,
    ) {
        const id = randomUUID();
        await dataSource.query(
            "INSERT INTO `capture_album` (`id`, `profileUserId`, `title`, `intro`, `visibility`) VALUES (?, ?, 'Album', ?, ?)",
            [id, ownerId, intro, visibility],
        );
        return id;
    }

    async function createAlbumItem(
        albumId: string,
        captureId: string,
        narrativeText: string,
    ) {
        const id = randomUUID();
        await dataSource.query(
            "INSERT INTO `capture_album_item` (`id`, `albumId`, `captureId`, `position`, `narrativeText`) VALUES (?, ?, ?, 0, ?)",
            [id, albumId, captureId, narrativeText],
        );
        return id;
    }

    async function follow(followerUserId: string, followedUserId: string) {
        await dataSource.query(
            "INSERT INTO `user_follow` (`followerUserId`, `followedUserId`) VALUES (?, ?)",
            [followerUserId, followedUserId],
        );
    }

    function findAs(
        viewerId: string | undefined,
        sourceType: ContentTranslationSourceType,
        sourceIds: string[],
        targetLocale: SupportedLocale,
    ): Promise<TranslationResponseDto[]> {
        return service.findTranslations(viewerId, {
            sourceType,
            sourceIds,
            targetLocale,
        });
    }

    it("returns a stored translation whose checksum matches the source", async () => {
        const userId = await createProfile();
        const bio = "Olá, eu sou o jogador.";
        await setBio(userId, bio);
        await storeTranslation(
            ContentTranslationSourceType.PROFILE_BIO,
            "profileUserId",
            userId,
            bio,
            "en",
            "Hello, I am the player.",
        );

        await expect(
            find(ContentTranslationSourceType.PROFILE_BIO, [userId], "en"),
        ).resolves.toEqual([
            {
                sourceId: userId,
                sourceLanguage: "pt-BR",
                targetLocale: "en",
                content: "Hello, I am the player.",
            },
        ]);
    });

    it("omits a missing translation and adds no job", async () => {
        const userId = await createProfile();
        await setBio(userId, "Sem tradução armazenada.");

        await expect(
            find(ContentTranslationSourceType.PROFILE_BIO, [userId], "en"),
        ).resolves.toEqual([]);

        const counts = await queue.getJobCounts();
        expect(Object.values(counts).every((count) => count === 0)).toBe(true);
        expect(enqueue).not.toHaveBeenCalled();
    });

    it("omits a translation after the source text changed", async () => {
        const userId = await createProfile();
        const oldBio = "Texto antes da edição.";
        await storeTranslation(
            ContentTranslationSourceType.PROFILE_BIO,
            "profileUserId",
            userId,
            oldBio,
            "en",
            "Text before the edit.",
        );
        await setBio(userId, "Texto depois da edição.");

        await expect(
            find(ContentTranslationSourceType.PROFILE_BIO, [userId], "en"),
        ).resolves.toEqual([]);
    });

    it("respects collection visibility", async () => {
        const ownerId = await createProfile();
        const viewerId = await createProfile();
        await dataSource.query("INSERT INTO `library` (`userId`) VALUES (?)", [
            ownerId,
        ]);
        const collectionId = randomUUID();
        await dataSource.query(
            "INSERT INTO `collection` (`id`, `libraryUserId`, `name`, `isPublic`) VALUES (?, ?, 'Private', 0)",
            [collectionId, ownerId],
        );
        const description = "Minha coleção secreta.";
        await dataSource.query(
            "UPDATE `collection` SET `description` = ? WHERE `id` = ?",
            [description, collectionId],
        );
        await storeTranslation(
            ContentTranslationSourceType.COLLECTION_DESCRIPTION,
            "collectionId",
            collectionId,
            description,
            "en",
            "My secret collection.",
        );

        const dto = {
            sourceType: ContentTranslationSourceType.COLLECTION_DESCRIPTION,
            sourceIds: [collectionId],
            targetLocale: "en" as const,
        };
        await expect(service.findTranslations(viewerId, dto)).resolves.toEqual(
            [],
        );
        await expect(service.findTranslations(ownerId, dto)).resolves.toEqual([
            {
                sourceId: collectionId,
                sourceLanguage: "pt-BR",
                targetLocale: "en",
                content: "My secret collection.",
            },
        ]);
    });

    it("respects capture caption visibility", async () => {
        const ownerId = await createProfile();
        const viewerId = await createProfile();
        const publicId = await createCapture(
            ownerId,
            CaptureVisibility.PUBLIC,
            "Legenda pública.",
        );
        const followersId = await createCapture(
            ownerId,
            CaptureVisibility.FOLLOWERS,
            "Legenda para seguidores.",
        );
        const privateId = await createCapture(
            ownerId,
            CaptureVisibility.PRIVATE,
            "Legenda privada.",
        );
        for (const [id, text] of [
            [publicId, "Legenda pública."],
            [followersId, "Legenda para seguidores."],
            [privateId, "Legenda privada."],
        ] as const) {
            await storeTranslation(
                ContentTranslationSourceType.CAPTURE_CAPTION,
                "captureId",
                id,
                text,
                "en",
                `EN ${id}`,
            );
        }
        const ids = [publicId, followersId, privateId];

        const anonymous = await findAs(
            undefined,
            ContentTranslationSourceType.CAPTURE_CAPTION,
            ids,
            "en",
        );
        expect(anonymous.map(({ sourceId }) => sourceId)).toEqual([publicId]);

        const viewer = await findAs(
            viewerId,
            ContentTranslationSourceType.CAPTURE_CAPTION,
            ids,
            "en",
        );
        expect(viewer.map(({ sourceId }) => sourceId)).toEqual([publicId]);

        await follow(viewerId, ownerId);
        const follower = await findAs(
            viewerId,
            ContentTranslationSourceType.CAPTURE_CAPTION,
            ids,
            "en",
        );
        expect(follower.map(({ sourceId }) => sourceId).sort()).toEqual(
            [publicId, followersId].sort(),
        );

        const owner = await findAs(
            ownerId,
            ContentTranslationSourceType.CAPTURE_CAPTION,
            ids,
            "en",
        );
        expect(owner.map(({ sourceId }) => sourceId).sort()).toEqual(
            ids.sort(),
        );
    });

    it("respects capture comment visibility through its capture", async () => {
        const ownerId = await createProfile();
        const viewerId = await createProfile();
        const publicCaptureId = await createCapture(
            ownerId,
            CaptureVisibility.PUBLIC,
            null,
        );
        const followersCaptureId = await createCapture(
            ownerId,
            CaptureVisibility.FOLLOWERS,
            null,
        );
        const publicCommentId = await createComment(
            publicCaptureId,
            ownerId,
            "Comentário público.",
        );
        const followersCommentId = await createComment(
            followersCaptureId,
            ownerId,
            "Comentário para seguidores.",
        );
        await storeTranslation(
            ContentTranslationSourceType.CAPTURE_COMMENT,
            "captureCommentId",
            publicCommentId,
            "Comentário público.",
            "en",
            "Public comment.",
        );
        await storeTranslation(
            ContentTranslationSourceType.CAPTURE_COMMENT,
            "captureCommentId",
            followersCommentId,
            "Comentário para seguidores.",
            "en",
            "Followers comment.",
        );
        const ids = [publicCommentId, followersCommentId];

        const viewer = await findAs(
            viewerId,
            ContentTranslationSourceType.CAPTURE_COMMENT,
            ids,
            "en",
        );
        expect(viewer.map(({ sourceId }) => sourceId)).toEqual([
            publicCommentId,
        ]);

        await follow(viewerId, ownerId);
        const follower = await findAs(
            viewerId,
            ContentTranslationSourceType.CAPTURE_COMMENT,
            ids,
            "en",
        );
        expect(follower.map(({ sourceId }) => sourceId).sort()).toEqual(
            ids.sort(),
        );
    });

    it("respects capture album intro visibility", async () => {
        const ownerId = await createProfile();
        const viewerId = await createProfile();
        const publicId = await createAlbum(
            ownerId,
            CaptureVisibility.PUBLIC,
            "Introdução pública.",
        );
        const followersId = await createAlbum(
            ownerId,
            CaptureVisibility.FOLLOWERS,
            "Introdução para seguidores.",
        );
        const privateId = await createAlbum(
            ownerId,
            CaptureVisibility.PRIVATE,
            "Introdução privada.",
        );
        for (const [id, text] of [
            [publicId, "Introdução pública."],
            [followersId, "Introdução para seguidores."],
            [privateId, "Introdução privada."],
        ] as const) {
            await storeTranslation(
                ContentTranslationSourceType.CAPTURE_ALBUM_INTRO,
                "captureAlbumId",
                id,
                text,
                "en",
                `EN ${id}`,
            );
        }
        const ids = [publicId, followersId, privateId];

        const viewer = await findAs(
            viewerId,
            ContentTranslationSourceType.CAPTURE_ALBUM_INTRO,
            ids,
            "en",
        );
        expect(viewer.map(({ sourceId }) => sourceId)).toEqual([publicId]);

        await follow(viewerId, ownerId);
        const follower = await findAs(
            viewerId,
            ContentTranslationSourceType.CAPTURE_ALBUM_INTRO,
            ids,
            "en",
        );
        expect(follower.map(({ sourceId }) => sourceId).sort()).toEqual(
            [publicId, followersId].sort(),
        );

        const owner = await findAs(
            ownerId,
            ContentTranslationSourceType.CAPTURE_ALBUM_INTRO,
            ids,
            "en",
        );
        expect(owner.map(({ sourceId }) => sourceId).sort()).toEqual(
            ids.sort(),
        );
    });

    it("respects album item visibility through its album and capture", async () => {
        const ownerId = await createProfile();
        const viewerId = await createProfile();
        const publicAlbumId = await createAlbum(
            ownerId,
            CaptureVisibility.PUBLIC,
            null,
        );
        const followersAlbumId = await createAlbum(
            ownerId,
            CaptureVisibility.FOLLOWERS,
            null,
        );
        const publicCaptureId = await createCapture(
            ownerId,
            CaptureVisibility.PUBLIC,
            null,
        );
        const followersCaptureId = await createCapture(
            ownerId,
            CaptureVisibility.FOLLOWERS,
            null,
        );
        const privateCaptureId = await createCapture(
            ownerId,
            CaptureVisibility.PRIVATE,
            null,
        );
        const visibleItemId = await createAlbumItem(
            publicAlbumId,
            publicCaptureId,
            "Narrativa visível.",
        );
        const followersCaptureItemId = await createAlbumItem(
            publicAlbumId,
            followersCaptureId,
            "Narrativa de captura para seguidores.",
        );
        const privateCaptureItemId = await createAlbumItem(
            publicAlbumId,
            privateCaptureId,
            "Narrativa de captura privada.",
        );
        const followersAlbumItemId = await createAlbumItem(
            followersAlbumId,
            publicCaptureId,
            "Narrativa de álbum para seguidores.",
        );
        for (const [id, text] of [
            [visibleItemId, "Narrativa visível."],
            [followersCaptureItemId, "Narrativa de captura para seguidores."],
            [privateCaptureItemId, "Narrativa de captura privada."],
            [followersAlbumItemId, "Narrativa de álbum para seguidores."],
        ] as const) {
            await storeTranslation(
                ContentTranslationSourceType.CAPTURE_ALBUM_ITEM_NARRATIVE,
                "captureAlbumItemId",
                id,
                text,
                "en",
                `EN ${id}`,
            );
        }
        const ids = [
            visibleItemId,
            followersCaptureItemId,
            privateCaptureItemId,
            followersAlbumItemId,
        ];

        const viewer = await findAs(
            viewerId,
            ContentTranslationSourceType.CAPTURE_ALBUM_ITEM_NARRATIVE,
            ids,
            "en",
        );
        expect(viewer.map(({ sourceId }) => sourceId)).toEqual([visibleItemId]);

        await follow(viewerId, ownerId);
        const follower = await findAs(
            viewerId,
            ContentTranslationSourceType.CAPTURE_ALBUM_ITEM_NARRATIVE,
            ids,
            "en",
        );
        expect(follower.map(({ sourceId }) => sourceId).sort()).toEqual(
            [
                visibleItemId,
                followersCaptureItemId,
                followersAlbumItemId,
            ].sort(),
        );

        const owner = await findAs(
            ownerId,
            ContentTranslationSourceType.CAPTURE_ALBUM_ITEM_NARRATIVE,
            ids,
            "en",
        );
        expect(owner.map(({ sourceId }) => sourceId).sort()).toEqual(
            ids.sort(),
        );
    });

    it("respects activity comment visibility through its parent activity", async () => {
        const ownerId = await createProfile();
        const viewerId = await createProfile();
        await dataSource.query("INSERT INTO `library` (`userId`) VALUES (?)", [
            ownerId,
        ]);

        const gamePublic = 980_001;
        const gameFollowers = 980_002;
        const gamePrivate = 980_003;
        for (const id of [gamePublic, gameFollowers, gamePrivate]) {
            await dataSource.query(
                "INSERT IGNORE INTO `game` (`id`, `name`, `slug`, `category`, `status`) VALUES (?, ?, ?, 0, 0)",
                [id, `TR Game ${id}`, `tr-game-${id}`],
            );
        }

        const entryPubId = randomUUID();
        const entryFolId = randomUUID();
        const entryPrivId = randomUUID();
        await dataSource.query(
            "INSERT INTO `collection_entry` (`id`, `libraryUserId`, `gameId`, `status`, `visibility`) VALUES (?, ?, ?, 'playing', 'public'), (?, ?, ?, 'playing', 'followers'), (?, ?, ?, 'playing', 'private')",
            [
                entryPubId,
                ownerId,
                gamePublic,
                entryFolId,
                ownerId,
                gameFollowers,
                entryPrivId,
                ownerId,
                gamePrivate,
            ],
        );

        const deletedPostId = randomUUID();
        await dataSource.query(
            "INSERT INTO `post` (`id`, `profileUserId`, `content`, `gameId`, `deletedAt`) VALUES (?, ?, 'Apagado', ?, NOW())",
            [deletedPostId, ownerId, gamePublic],
        );

        const makeActComment = async (
            column: string,
            targetId: string,
            type: string,
            text: string,
        ) => {
            const actId = randomUUID();
            await dataSource.query(
                `INSERT INTO \`activity\` (\`id\`, \`type\`, \`profileUserId\`, \`${column}\`) VALUES (?, ?, ?, ?)`,
                [actId, type, ownerId, targetId],
            );
            const commentId = randomUUID();
            await dataSource.query(
                "INSERT INTO `activity_comment` (`id`, `activityId`, `profileUserId`, `content`) VALUES (?, ?, ?, ?)",
                [commentId, actId, ownerId, text],
            );
            await storeTranslation(
                ContentTranslationSourceType.ACTIVITY_COMMENT,
                "activityCommentId",
                commentId,
                text,
                "en",
                `EN ${commentId}`,
            );
            return commentId;
        };

        const pubCommentId = await makeActComment(
            "collectionEntryId",
            entryPubId,
            "COLLECTION_ENTRY",
            "Comentário público.",
        );
        const folCommentId = await makeActComment(
            "collectionEntryId",
            entryFolId,
            "COLLECTION_ENTRY",
            "Comentário para seguidores.",
        );
        const privCommentId = await makeActComment(
            "collectionEntryId",
            entryPrivId,
            "COLLECTION_ENTRY",
            "Comentário privado.",
        );
        const delPostActCommentId = await makeActComment(
            "postId",
            deletedPostId,
            "POST",
            "Comentário em post apagado.",
        );
        const ids = [
            pubCommentId,
            folCommentId,
            privCommentId,
            delPostActCommentId,
        ];

        const guest = await findAs(
            undefined,
            ContentTranslationSourceType.ACTIVITY_COMMENT,
            ids,
            "en",
        );
        expect(guest.map(({ sourceId }) => sourceId)).toEqual([pubCommentId]);

        await follow(viewerId, ownerId);
        const follower = await findAs(
            viewerId,
            ContentTranslationSourceType.ACTIVITY_COMMENT,
            ids,
            "en",
        );
        expect(follower.map(({ sourceId }) => sourceId).sort()).toEqual(
            [pubCommentId, folCommentId].sort(),
        );

        const owner = await findAs(
            ownerId,
            ContentTranslationSourceType.ACTIVITY_COMMENT,
            ids,
            "en",
        );
        expect(owner.map(({ sourceId }) => sourceId).sort()).toEqual(
            [pubCommentId, folCommentId, privCommentId].sort(),
        );
    });

    it("omits post comment translations when the parent post is soft-deleted", async () => {
        const ownerId = await createProfile();
        const gameId = 980_004;
        await dataSource.query(
            "INSERT IGNORE INTO `game` (`id`, `name`, `slug`, `category`, `status`) VALUES (?, ?, ?, 0, 0)",
            [gameId, "TR Post Game", "tr-post-game"],
        );
        const livePostId = randomUUID();
        const deletedPostId = randomUUID();
        await dataSource.query(
            "INSERT INTO `post` (`id`, `profileUserId`, `content`, `gameId`, `deletedAt`) VALUES (?, ?, 'Ativo', ?, NULL), (?, ?, 'Apagado', ?, NOW())",
            [livePostId, ownerId, gameId, deletedPostId, ownerId, gameId],
        );
        const liveCommentId = randomUUID();
        const deletedCommentId = randomUUID();
        await dataSource.query(
            "INSERT INTO `post_comment` (`id`, `postId`, `profileUserId`, `content`) VALUES (?, ?, ?, 'Comentário ativo.'), (?, ?, ?, 'Comentário apagado.')",
            [
                liveCommentId,
                livePostId,
                ownerId,
                deletedCommentId,
                deletedPostId,
                ownerId,
            ],
        );
        await storeTranslation(
            ContentTranslationSourceType.POST_COMMENT,
            "postCommentId",
            liveCommentId,
            "Comentário ativo.",
            "en",
            "Active comment.",
        );
        await storeTranslation(
            ContentTranslationSourceType.POST_COMMENT,
            "postCommentId",
            deletedCommentId,
            "Comentário apagado.",
            "en",
            "Deleted post comment.",
        );

        const result = await findAs(
            undefined,
            ContentTranslationSourceType.POST_COMMENT,
            [liveCommentId, deletedCommentId],
            "en",
        );
        expect(result.map(({ sourceId }) => sourceId)).toEqual([liveCommentId]);
    });

    it("rejects more than 50 source ids", async () => {
        const body = {
            sourceType: ContentTranslationSourceType.PROFILE_BIO,
            sourceIds: Array.from({ length: 51 }, () => randomUUID()),
            targetLocale: "en",
        };

        await expect(
            strictValidation.transform(body, {
                type: "body",
                metatype: FindTranslationsRequestDto,
            }),
        ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("rejects an unknown body property", async () => {
        const body = {
            sourceType: ContentTranslationSourceType.PROFILE_BIO,
            sourceIds: [randomUUID()],
            targetLocale: "en",
            viewerId: "someone",
        };

        await expect(
            strictValidation.transform(body, {
                type: "body",
                metatype: FindTranslationsRequestDto,
            }),
        ).rejects.toBeInstanceOf(BadRequestException);
    });
});
