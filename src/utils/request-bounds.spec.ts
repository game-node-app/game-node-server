import "reflect-metadata";
import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { BaseFindDto } from "./base-find.dto";
import { BaseCursorFindDto } from "./base-cursor-find.dto";
import { FindCollectionEntriesDto } from "../collections/collections-entries/dto/find-collection-entries.dto";
import { FindCollectionEntriesForCollectionIdDto } from "../collections/collections-entries/dto/find-collection-entries-for-collection-id.dto";
import { GetAchievementsV2RequestDto } from "../achievements/dto/get-achievements-request.dto";
import { FindGamesByCollectionTypeRequestDto } from "../game/game-repository/dto/game-repository-collection.dto";
import { GameRepositoryFindAllDto } from "../game/game-repository/dto/game-repository-find-all.dto";
import { GameRepositoryFindOneDto } from "../game/game-repository/dto/game-repository-find-one.dto";
import { GameRepositoryFilterDto } from "../game/game-repository/dto/game-repository-filter.dto";
import { FindReviewDto } from "../reviews/dto/find-review.dto";
import { FindAllCommentsDto } from "../comment/dto/find-all-comments.dto";
import { CreateReviewDto } from "../reviews/dto/create-review.dto";
import { CreateCommentDto } from "../comment/dto/create-comment.dto";
import { UpdateCommentDto } from "../comment/dto/update-comment.dto";
import { CreatePostDto } from "../posts/dto/create-post.dto";
import { isAllowedGameRelations, MAX_USER_HTML_LENGTH } from "./request-bounds";
import type { Type } from "@nestjs/common";

// Mirrors main.ts: ValidationPipe({ transform, enableImplicitConversion }).
const pipe = new ValidationPipe({
    transform: true,
    transformOptions: { enableImplicitConversion: true },
});

const transform = <T>(
    metatype: Type<T>,
    value: object,
    type: "body" | "query" = "body",
) => pipe.transform(value, { type, metatype }) as Promise<T>;

describe("request bounds", () => {
    it.each([
        [{ limit: "500" }, 100],
        [{ limit: "50" }, 50],
        [{}, 20],
    ])(
        "clamps the base page limit from the query: %j",
        async (query, limit) => {
            await expect(
                transform(BaseFindDto, query, "query"),
            ).resolves.toMatchObject({ limit });
            await expect(
                transform(BaseCursorFindDto, query, "query"),
            ).resolves.toMatchObject({ limit });
        },
    );

    it("still rejects a non-numeric limit", async () => {
        await expect(
            transform(BaseFindDto, { limit: "abc" }, "query"),
        ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("lets whole-set endpoints go up to the large cap, and only those", async () => {
        const limit = 999999;
        await expect(
            transform(FindCollectionEntriesForCollectionIdDto, { limit }),
        ).resolves.toMatchObject({ limit: 1000 });
        await expect(
            transform(FindCollectionEntriesDto, { limit }),
        ).resolves.toMatchObject({ limit: 100 });
        await expect(
            transform(GetAchievementsV2RequestDto, { limit }, "query"),
        ).resolves.toMatchObject({ limit: 1000 });
        await expect(
            transform(FindGamesByCollectionTypeRequestDto, {
                collectionType: "upcoming",
                limit: 1000,
            }),
        ).resolves.toMatchObject({ limit: 1000 });
    });

    it("bounds game ids and relations", async () => {
        // DEFAULT_GAME_INFO_VIEW_DTO: the largest relations object a client sends (9 paths).
        const infoRelations = {
            cover: true,
            genres: true,
            themes: true,
            gameModes: true,
            artworks: true,
            screenshots: true,
            platforms: true,
            involvedCompanies: { company: true },
        };
        // The share card and a collection entry: the other nested payloads clients send.
        const shareRelations = {
            cover: true,
            artworks: true,
            screenshots: true,
            platforms: true,
            involvedCompanies: { company: true },
        };
        const gameIds = Array.from({ length: 100 }, (_, i) => i + 1);
        // What clients send: game info/share for one game, and a full batch with covers and platforms.
        for (const body of [
            { gameIds: [1], relations: infoRelations },
            // Exactly at the path cap.
            { gameIds: [1], relations: { ...infoRelations, videos: true } },
            { gameIds: [1], relations: shareRelations },
            { gameIds, relations: { cover: true, platforms: true } },
        ])
            await expect(
                transform(GameRepositoryFindAllDto, body),
            ).resolves.toBeDefined();

        for (const body of [
            // One id over the batch ceiling.
            { gameIds: [...gameIds, 101] },
            // One relation path over the cap.
            {
                gameIds: [1],
                relations: { ...infoRelations, videos: true, keywords: true },
            },
            // The request that took the API down: a full batch, each with nested relations.
            {
                gameIds,
                relations: {
                    similarGames: { cover: true },
                    dlcs: { cover: true },
                },
            },
            { gameIds: [1], relations: { a: { b: { c: true } } } },
        ])
            await expect(
                transform(GameRepositoryFindAllDto, body),
            ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("allows only public game catalog relations and rejects user-data, inverse, internal or malformed paths", async () => {
        for (const relations of [
            { cover: true, platforms: true },
            { cover: false },
            { involvedCompanies: { company: true } },
            { gameEngines: { logo: true } },
            { versionParent: { cover: true } },
            { dlcs: { cover: true, platforms: true } },
        ]) {
            await expect(
                transform(GameRepositoryFindOneDto, { relations }),
            ).resolves.toBeDefined();
            await expect(
                transform(GameRepositoryFindAllDto, {
                    gameIds: [1],
                    relations,
                }),
            ).resolves.toBeDefined();
        }

        const rejectedRelations = [
            // User library entries reachable through GamePlatform (bypasses library visibility).
            { platforms: { collectionEntries: true } },
            // High-cardinality inverse catalog relations.
            { platforms: { games: true } },
            { genres: { games: true } },
            { themes: { games: true } },
            { gameModes: { game: true } },
            { playerPerspectives: { games: true } },
            { keywords: { game: true } },
            { franchises: { games: true } },
            { involvedCompanies: { games: true } },
            { gameEngines: { games: true } },
            { cover: { game: true } },
            // Internal or unknown relations.
            { statisticsTarget: true },
            { externalGames: { psnExtraMappings: true } },
            { dlcs: { statisticsTarget: true } },
            { dlcs: { dlcs: true } },
            { "platforms.collectionEntries": true },
            { unknownRelation: true },
            // Non-boolean or non-plain-object values.
            { cover: "true" },
            { platforms: ["collectionEntries"] },
            { involvedCompanies: { company: { logo: true } } },
        ];

        for (const prototypeKeyPayload of [
            JSON.parse('{"__proto__":{"polluted":true}}'),
            { constructor: true },
            { toString: true },
        ]) {
            expect(isAllowedGameRelations(prototypeKeyPayload)).toBe(false);
        }

        for (const relations of rejectedRelations) {
            await expect(
                transform(GameRepositoryFindOneDto, { relations }),
            ).rejects.toBeInstanceOf(BadRequestException);
            await expect(
                transform(GameRepositoryFindAllDto, {
                    gameIds: [1],
                    relations,
                }),
            ).rejects.toBeInstanceOf(BadRequestException);
            await expect(
                transform(FindGamesByCollectionTypeRequestDto, {
                    collectionType: "upcoming",
                    limit: 1,
                    relations,
                }),
            ).rejects.toBeInstanceOf(BadRequestException);
        }
    });

    it("bounds the release calendar's rows and the page offset", async () => {
        await expect(
            transform(FindGamesByCollectionTypeRequestDto, {
                collectionType: "upcoming",
                limit: 1000,
                relations: { cover: true, platforms: true },
            }),
        ).resolves.toBeDefined();
        await expect(
            transform(FindGamesByCollectionTypeRequestDto, {
                collectionType: "upcoming",
                limit: 1000,
                relations: { similarGames: { cover: true } },
            }),
        ).rejects.toBeInstanceOf(BadRequestException);
        await expect(
            transform(BaseFindDto, { offset: "10001" }, "query"),
        ).rejects.toBeInstanceOf(BadRequestException);
    });

    it.each([
        [CreateReviewDto, { gameId: 1, rating: 5 }],
        [CreateCommentDto, { sourceId: "a".repeat(36), sourceType: "review" }],
        [UpdateCommentDto, { sourceType: "review" }],
        [CreatePostDto, { gameId: 1 }],
    ] as [Type<object>, object][])(
        "caps user-written HTML content: %p",
        async (metatype, rest) => {
            const at = "a".repeat(MAX_USER_HTML_LENGTH);
            await expect(
                transform(metatype, { ...rest, content: at }),
            ).resolves.toMatchObject({ content: at });
            await expect(
                transform(metatype, { ...rest, content: at + "a" }),
            ).rejects.toBeInstanceOf(BadRequestException);
        },
    );

    it("leaves non-array values to the existing validators", async () => {
        const error = await transform(
            GameRepositoryFilterDto,
            { category: "1" },
            "query",
        ).catch((e: BadRequestException) => e.getResponse());
        expect(JSON.stringify(error)).not.toContain("at most");
    });

    it("accepts only flat column orderings, so an order cannot join relations", async () => {
        await expect(
            transform(
                FindReviewDto,
                { orderBy: { createdAt: "DESC", rating: "asc" } },
                "query",
            ),
        ).resolves.toMatchObject({
            orderBy: { createdAt: "DESC", rating: "asc" },
        });
        await expect(
            transform(FindReviewDto, {}, "query"),
        ).resolves.toBeInstanceOf(FindReviewDto);

        for (const orderBy of [
            { game: { platforms: { games: { id: "ASC" } } } },
            { createdAt: { direction: "DESC" } },
            { createdAt: "DESC, (SELECT SLEEP(5))" },
            "createdAt",
        ]) {
            await expect(
                transform(FindReviewDto, { orderBy }, "query"),
            ).rejects.toBeInstanceOf(BadRequestException);
        }
        await expect(
            transform(FindAllCommentsDto, {
                sourceId: "00000000-0000-0000-0000-000000000000",
                sourceType: "review",
                orderBy: { review: { game: { genres: { games: "ASC" } } } },
            }),
        ).rejects.toBeInstanceOf(BadRequestException);
    });
});
