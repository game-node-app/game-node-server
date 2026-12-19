import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import { createAwardsTestDatabase } from "../../test/awards/awards-test-database";
import { ContentTranslationSweepService } from "./content-translation-sweep.service";
import { CONTENT_TRANSLATION_JOB_NAME } from "./content-translation-queue.service";
import { ContentTranslationSourceType } from "./translation.registry";
import { sha256Hex } from "./translation.text";

describe("ContentTranslationSweepService (integration)", () => {
    type TranslationJob = {
        name: string;
        data: { sourceType: ContentTranslationSourceType; sourceId: string };
    };

    let cleanup: () => Promise<void>;
    let dataSource: DataSource;
    let sweep: ContentTranslationSweepService;
    const addBulk = jest.fn(
        async (_jobs: TranslationJob[]): Promise<unknown[]> => [],
    );
    const queue = { addBulk };

    const createProfile = async (): Promise<string> => {
        const userId = randomUUID();
        await dataSource.query(
            "INSERT INTO profile (userId, username, createdAt, updatedAt) VALUES (?, ?, NOW(), NOW())",
            [userId, `u_${userId.slice(0, 16)}`],
        );
        await dataSource.query(
            "INSERT IGNORE INTO library (userId) VALUES (?)",
            [userId],
        );
        return userId;
    };

    // One game per review: collection_entry is unique per (library, game).
    let nextGameId = 2;

    const createReview = async (
        content: string | null,
        profileUserId: string,
    ): Promise<string> => {
        const id = randomUUID();
        const collectionEntryId = randomUUID();
        const gameId = nextGameId++;
        await dataSource.query(
            "INSERT INTO game (id, name, slug) VALUES (?, ?, ?)",
            [
                gameId,
                `Translation fixture ${gameId}`,
                `translation-fixture-${gameId}`,
            ],
        );
        await dataSource.query(
            "INSERT INTO collection_entry (id, gameId, libraryUserId, status) VALUES (?, ?, ?, 'planned')",
            [collectionEntryId, gameId, profileUserId],
        );
        await dataSource.query(
            `INSERT INTO review (id, content, rating, gameId, profileUserId, collectionEntryId, createdAt, updatedAt)
             VALUES (?, ?, 4, ?, ?, ?, NOW(), NOW())`,
            [id, content, gameId, profileUserId, collectionEntryId],
        );
        return id;
    };

    const storeTranslation = async (reviewId: string, checksum: string) => {
        await dataSource.query(
            `INSERT INTO content_translation
                (id, sourceType, reviewId, targetLocale, sourceLanguage, sourceChecksum, content, model, createdAt, updatedAt)
             VALUES (?, 'review', ?, 'en', 'pt', ?, 'stored', 'test-model', NOW(), NOW())`,
            [randomUUID(), reviewId, checksum],
        );
    };

    const storeFailure = async (reviewId: string, checksum: string) => {
        await dataSource.query(
            `INSERT INTO content_translation
                (id, sourceType, reviewId, targetLocale, sourceLanguage, sourceChecksum, content, model, failedAt, failureReason, createdAt, updatedAt)
             VALUES (?, 'review', ?, 'en', 'pt', ?, '', 'test-model', NOW(), 'truncated or empty', NOW(), NOW())`,
            [randomUUID(), reviewId, checksum],
        );
    };

    const reviewJobs = () =>
        addBulk.mock.calls
            .flatMap(([jobs]) => jobs)
            .filter(
                ({ data }) =>
                    data.sourceType === ContentTranslationSourceType.REVIEW,
            );

    beforeAll(async () => {
        ({ source: dataSource, destroy: cleanup } =
            await createAwardsTestDatabase("content_translation_sweep_test"));
        await dataSource.query(
            "INSERT INTO game (id, name, slug) VALUES (1, 'Translation fixture', 'translation-fixture')",
        );
        sweep = new ContentTranslationSweepService(dataSource, queue as any);
    });

    afterAll(async () => {
        await cleanup?.();
    });

    beforeEach(async () => {
        addBulk.mockClear();
        await dataSource.query("DELETE FROM content_translation");
        await dataSource.query("DELETE FROM review");
        await dataSource.query("DELETE FROM collection_entry");
        await dataSource.query("DELETE FROM library");
        await dataSource.query("DELETE FROM profile");
    });

    it("enqueues untranslated and stale reviews only", async () => {
        const profileUserId = await createProfile();
        const untranslated = await createReview(
            "<p>Sem tradução</p>",
            profileUserId,
        );
        const upToDate = await createReview("<p>Traduzido</p>", profileUserId);
        const stale = await createReview("<p>Desatualizado</p>", profileUserId);
        const empty = await createReview(null, profileUserId);

        await storeTranslation(upToDate, sha256Hex("<p>Traduzido</p>"));
        await storeTranslation(stale, sha256Hex("<p>Texto antigo</p>"));

        await sweep.sweep();

        const ids = reviewJobs()
            .map(({ data }) => data.sourceId)
            .sort();
        expect(ids).toEqual([untranslated, stale].sort());
        expect(reviewJobs()[0].name).toBe(CONTENT_TRANSLATION_JOB_NAME);
        expect(ids).not.toContain(upToDate);
        expect(ids).not.toContain(empty);
    });

    it("enqueues cleared text that still has translation rows", async () => {
        const profileUserId = await createProfile();
        const cleared = await createReview(null, profileUserId);
        await storeTranslation(cleared, sha256Hex("<p>Texto antigo</p>"));

        await sweep.sweep();

        expect(reviewJobs().map(({ data }) => data.sourceId)).toEqual([
            cleared,
        ]);
    });

    it("skips a recorded failure until the source text changes", async () => {
        const profileUserId = await createProfile();
        const reviewId = await createReview(
            "<p>Texto que falha</p>",
            profileUserId,
        );
        await storeFailure(reviewId, sha256Hex("<p>Texto que falha</p>"));

        await sweep.sweep();
        expect(reviewJobs()).toHaveLength(0);

        const changed = "<p>Texto editado</p>";
        await dataSource.query("UPDATE review SET content = ? WHERE id = ?", [
            changed,
            reviewId,
        ]);
        await sweep.sweep();

        expect(reviewJobs().map(({ data }) => data.sourceId)).toEqual([
            reviewId,
        ]);
    });

    it("adds bulk jobs with no jobId", async () => {
        const profileUserId = await createProfile();
        await createReview("<p>Sem tradução</p>", profileUserId);

        await sweep.sweep();

        const [jobs] = addBulk.mock.calls[0];
        expect(jobs[0]).toEqual({
            name: CONTENT_TRANSLATION_JOB_NAME,
            data: {
                sourceType: ContentTranslationSourceType.REVIEW,
                sourceId: expect.any(String),
            },
        });
    });
});
