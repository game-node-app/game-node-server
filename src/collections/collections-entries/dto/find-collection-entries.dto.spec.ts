import "reflect-metadata";
import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { FindCollectionEntriesDto } from "./find-collection-entries.dto";
import { FindCollectionEntriesForCollectionIdDto } from "./find-collection-entries-for-collection-id.dto";
import { FindFavoriteCollectionEntriesDto } from "./find-favorite-collection-entries.dto";
import { FindCollectionEntriesOrderBy } from "./collection-entries-order-by.dto";
import { CollectionEntryStatus } from "../collections-entries.constants";
import { LibraryVisibility } from "../../../libraries/library-visibility.constants";
import type { Type } from "@nestjs/common";

// Mirrors main.ts: ValidationPipe({ transform, enableImplicitConversion }).
const pipe = new ValidationPipe({
    transform: true,
    transformOptions: { enableImplicitConversion: true },
});

function transform<T>(metatype: Type<T>, query: object): Promise<T> {
    return pipe.transform(query, {
        type: "query",
        metatype,
    }) as Promise<T>;
}

const values = (count: number, value: (index: number) => unknown) =>
    Array.from({ length: count }, (_, index) => value(index));

describe("FindCollectionEntriesDto", () => {
    it("parses status as a single value or a list the same way", async () => {
        const single = await transform(FindCollectionEntriesDto, {
            status: "playing",
        });
        const bracketed = await transform(FindCollectionEntriesDto, {
            "status[]": "playing",
        });
        const repeated = await transform(FindCollectionEntriesDto, {
            "status[]": ["playing", "finished"],
        });

        expect(single.status).toEqual([CollectionEntryStatus.PLAYING]);
        expect(bracketed.status).toEqual(single.status);
        expect(repeated.status).toEqual([
            CollectionEntryStatus.PLAYING,
            CollectionEntryStatus.FINISHED,
        ]);
    });

    it("parses the new filters from query strings", async () => {
        const dto = await transform(FindCollectionEntriesDto, {
            "platformIds[]": ["6", "8"],
            "genreIds[]": "12",
            "collectionIds[]": ["collection-1", "collection-2"],
            notInCollection: "true",
            isFavorite: "1",
            hasReview: "true",
            minRating: "4.5",
            includeUnrated: "true",
            playtimeMinSeconds: "3600",
            playtimeMaxSeconds: "7200",
            releaseYearFrom: "2010",
            releaseYearTo: "2026",
            finishYearFrom: "2015",
            finishYearTo: "2025",
            addedFrom: "2026-01-01",
            addedTo: "2026-02-01",
            "visibility[]": ["public", "followers"],
            inCommon: "1",
            match: "any",
        });

        expect(dto.platformIds).toEqual([6, 8]);
        expect(dto.genreIds).toEqual([12]);
        expect(dto.collectionIds).toEqual(["collection-1", "collection-2"]);
        expect(dto.notInCollection).toBe(true);
        expect(dto.isFavorite).toBe(true);
        expect(dto.hasReview).toBe(true);
        expect(dto.minRating).toBe(4.5);
        expect(dto.includeUnrated).toBe(true);
        expect(dto.playtimeMinSeconds).toBe(3600);
        expect(dto.playtimeMaxSeconds).toBe(7200);
        expect(dto.releaseYearFrom).toBe(2010);
        expect(dto.releaseYearTo).toBe(2026);
        expect(dto.finishYearFrom).toBe(2015);
        expect(dto.finishYearTo).toBe(2025);
        expect(dto.addedFrom).toEqual(new Date("2026-01-01"));
        expect(dto.addedTo).toEqual(new Date("2026-02-01"));
        expect(dto.visibility).toEqual([
            LibraryVisibility.Public,
            LibraryVisibility.Followers,
        ]);
        expect(dto.inCommon).toBe(true);
        expect(dto.match).toBe("any");
    });

    it("keeps blank query values undefined", async () => {
        const dto = await transform(FindCollectionEntriesDto, {
            status: "",
            platformIds: "",
            genreIds: "",
            collectionIds: "",
            notInCollection: "",
            isFavorite: "",
            hasReview: "",
            minRating: "",
            includeUnrated: "",
            playtimeMinSeconds: "",
            playtimeMaxSeconds: "",
            releaseYearFrom: "",
            releaseYearTo: "",
            finishYearFrom: "",
            finishYearTo: "",
            addedFrom: "",
            addedTo: "",
            visibility: "",
            inCommon: "",
            match: "",
            orderBy: "",
        });

        expect(dto.status).toBeUndefined();
        expect(dto.platformIds).toBeUndefined();
        expect(dto.genreIds).toBeUndefined();
        expect(dto.collectionIds).toBeUndefined();
        expect(dto.notInCollection).toBeUndefined();
        expect(dto.isFavorite).toBeUndefined();
        expect(dto.hasReview).toBeUndefined();
        expect(dto.minRating).toBeUndefined();
        expect(dto.includeUnrated).toBeUndefined();
        expect(dto.playtimeMinSeconds).toBeUndefined();
        expect(dto.playtimeMaxSeconds).toBeUndefined();
        expect(dto.releaseYearFrom).toBeUndefined();
        expect(dto.releaseYearTo).toBeUndefined();
        expect(dto.finishYearFrom).toBeUndefined();
        expect(dto.finishYearTo).toBeUndefined();
        expect(dto.addedFrom).toBeUndefined();
        expect(dto.addedTo).toBeUndefined();
        expect(dto.visibility).toBeUndefined();
        expect(dto.inCommon).toBeUndefined();
        expect(dto.match).toBeUndefined();
        expect(dto.orderBy).toBeUndefined();
    });

    it("keeps hasCustomCover parsing as before", async () => {
        const dto = await transform(FindCollectionEntriesDto, {
            hasCustomCover: "true",
        });
        expect(dto.hasCustomCover).toBe(true);
    });

    it.each([
        ["true", true],
        ["1", true],
        [true, true],
        [1, true],
        ["false", false],
        ["0", false],
        [false, false],
        [0, false],
    ])("parses isFavorite=%p as %p", async (raw, expected) => {
        const dto = await transform(FindCollectionEntriesDto, {
            isFavorite: raw,
        });
        expect(dto.isFavorite).toBe(expected);
    });

    it.each(["tru", "fals", "yes", "2"])(
        "rejects isFavorite=%p instead of turning it into a false filter",
        async (raw) => {
            await expect(
                transform(FindCollectionEntriesDto, { isFavorite: raw }),
            ).rejects.toBeInstanceOf(BadRequestException);
        },
    );

    it.each([
        ["status", values(51, () => CollectionEntryStatus.PLAYING)],
        ["platformIds", values(51, (index) => index + 1)],
        ["genreIds", values(51, (index) => index + 1)],
        ["collectionIds", values(51, (index) => `collection-${index}`)],
        ["visibility", values(51, () => LibraryVisibility.Public)],
    ])("rejects more than 50 %s values", async (property, list) => {
        await expect(
            transform(FindCollectionEntriesDto, { [`${property}[]`]: list }),
        ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("accepts exactly 50 list values", async () => {
        const dto = await transform(FindCollectionEntriesDto, {
            "platformIds[]": values(50, (index) => index + 1),
        });
        expect(dto.platformIds).toHaveLength(50);
    });

    it.each([
        [{ playtimeMinSeconds: 60, playtimeMaxSeconds: 59 }],
        [{ releaseYearFrom: 2026, releaseYearTo: 2010 }],
        [{ finishYearFrom: 2026, finishYearTo: 2010 }],
        [{ addedFrom: "2026-02-01", addedTo: "2026-01-31" }],
    ])("rejects an inverted range: %j", async (query) => {
        await expect(
            transform(FindCollectionEntriesDto, query),
        ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("accepts equal range bounds", async () => {
        const dto = await transform(FindCollectionEntriesDto, {
            playtimeMinSeconds: 60,
            playtimeMaxSeconds: 60,
            releaseYearFrom: 2026,
            releaseYearTo: 2026,
            finishYearFrom: 2026,
            finishYearTo: 2026,
            addedFrom: "2026-01-01",
            addedTo: "2026-01-01",
        });
        expect(dto.playtimeMinSeconds).toBe(60);
        expect(dto.releaseYearFrom).toBe(2026);
        expect(dto.finishYearFrom).toBe(2026);
    });

    it.each([-0.5, 5.5, 6])("rejects rating %s", async (rating) => {
        await expect(
            transform(FindCollectionEntriesDto, { minRating: rating }),
        ).rejects.toBeInstanceOf(BadRequestException);
    });

    it.each([0, 4.5, 5])("accepts rating %s", async (rating) => {
        const dto = await transform(FindCollectionEntriesDto, {
            minRating: rating,
        });
        expect(dto.minRating).toBe(rating);
    });

    it("rejects an unknown match mode", async () => {
        await expect(
            transform(FindCollectionEntriesDto, { match: "some" }),
        ).rejects.toBeInstanceOf(BadRequestException);
    });

    it.each(["all", "any"])("accepts match=%s", async (match) => {
        const dto = await transform(FindCollectionEntriesDto, { match });
        expect(dto.match).toBe(match);
    });

    it("rejects more than one orderBy key", async () => {
        await expect(
            transform(FindCollectionEntriesDto, {
                "orderBy[addedDate]": "ASC",
                "orderBy[title]": "DESC",
            }),
        ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("rejects an unknown orderBy key", async () => {
        await expect(
            transform(FindCollectionEntriesDto, {
                "orderBy[createdAt]": "ASC",
            }),
        ).rejects.toBeInstanceOf(BadRequestException);
    });

    it.each([
        "addedDate",
        "lastActivity",
        "releaseDate",
        "title",
        "rating",
        "playtime",
        "userCustom",
    ] satisfies (keyof FindCollectionEntriesOrderBy)[])(
        "accepts the %s sort key",
        async (key) => {
            const dto = await transform(FindCollectionEntriesDto, {
                [`orderBy[${key}]`]: "DESC",
            });
            expect(dto.orderBy).toEqual({ [key]: "DESC" });
        },
    );

    it("normalizes the sort direction", async () => {
        const dto = await transform(FindCollectionEntriesDto, {
            "orderBy[title]": "desc",
        });
        expect(dto.orderBy).toEqual({ title: "DESC" });
    });

    it.each([
        FindCollectionEntriesForCollectionIdDto,
        FindFavoriteCollectionEntriesDto,
    ])("inherits the filters on %p", async (metatype) => {
        const dto = await transform(metatype, { status: "playing" });
        expect((dto as FindCollectionEntriesDto).status).toEqual([
            CollectionEntryStatus.PLAYING,
        ]);
    });
});
