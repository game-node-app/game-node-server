import "reflect-metadata";
import { DataSource } from "typeorm";
import { createNotificationTestDataSource } from "../../../test/notifications/notification-test-harness";
import { ConnectionProviderRegistry } from "../../connection/connection-provider.registry";
import { EConnectionType } from "../../connection/connections.constants";
import { ImporterService } from "../importer.service";
import { ImporterSearchService } from "./importer-search.service";
import { EImporterSource } from "../importer.constants";
import { ImporterProcessedEntry } from "../entity/importer-processed-entry.entity";
import { ImporterIgnoredEntry } from "../entity/importer-ignored-entry.entity";
import { CollectionEntry } from "../../collections/collections-entries/entities/collection-entry.entity";
import { Game } from "../../game/game-repository/entities/game.entity";

const USER = "25200000-0000-4000-8000-000000000001";
const GAME_BASE = 9_820_000;
const GAME_COUNT = 5_000;
const TITLE_MATCH = "Enter the Gungeon";
const ALIAS_MATCH = "Gungeon Alias";
const MATCH_EVERY = 100;

function percentile(samples: number[], p: number) {
    const sorted = [...samples].sort((a, b) => a - b);
    return sorted[Math.floor((sorted.length - 1) * p)];
}

describe("importer queue search", () => {
    let source: DataSource;
    let service: ImporterService;

    beforeAll(async () => {
        source = await createNotificationTestDataSource();
        const range = [GAME_BASE, GAME_BASE + GAME_COUNT - 1];
        await source.query(
            "DELETE FROM game_alternative_name WHERE gameId BETWEEN ? AND ?",
            range,
        );
        await source.query("DELETE FROM game WHERE id BETWEEN ? AND ?", range);

        const games = Array.from({ length: GAME_COUNT }, (_, index) => [
            GAME_BASE + index,
            index % MATCH_EVERY === 0
                ? `${TITLE_MATCH} ${index}`
                : `Queue Fixture ${index}`,
            `queue-fixture-${index}`,
        ]);
        await source.query("INSERT INTO game (id, name, slug) VALUES ?", [
            games,
        ]);
        const aliases = Array.from({ length: GAME_COUNT }, (_, index) => [
            9_830_000 + index,
            GAME_BASE + index,
            index % MATCH_EVERY === 1
                ? `${ALIAS_MATCH} ${index}`
                : `Alias Fixture ${index}`,
        ]);
        await source.query(
            "INSERT INTO game_alternative_name (id, gameId, name) VALUES ?",
            [aliases],
        );

        const registry = new ConnectionProviderRegistry();
        service = new ImporterService(
            source.getRepository(ImporterProcessedEntry),
            source.getRepository(ImporterIgnoredEntry),
            new ImporterSearchService(source.getRepository(Game)),
            {
                findOneByUserIdAndTypeOrFail: async () => ({
                    id: 1,
                    sourceUserId: "account",
                    type: EConnectionType.STEAM,
                }),
            } as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            registry,
            source.getRepository(CollectionEntry),
            source.getRepository(Game),
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
        );
        // Provider mappings carry no name, like Epic namespaces; only the catalog can match.
        registry.register({
            ...registry.get("steam"),
            syncHandlers: {
                fetchLibraryGames: async () =>
                    Array.from({ length: GAME_COUNT }, (_, index) => ({
                        id: index + 1,
                        gameId: GAME_BASE + index,
                        preferredPlatformId: 6,
                        name: null,
                    })) as any,
            },
        });
    }, 120_000);

    afterAll(async () => {
        const range = [GAME_BASE, GAME_BASE + GAME_COUNT - 1];
        await source.query(
            "DELETE FROM game_alternative_name WHERE gameId BETWEEN ? AND ?",
            range,
        );
        await source.query("DELETE FROM game WHERE id BETWEEN ? AND ?", range);
        await source.destroy();
    });

    it("matches catalog titles and alternative names without a mapping name", async () => {
        const result = await service.findEntriesWithSummary(
            USER,
            EImporterSource.STEAM,
            { search: "gungeon", limit: 20 },
        );
        const expected = Math.ceil(GAME_COUNT / MATCH_EVERY) * 2;
        expect(result.pagination.totalItems).toBe(expected);
        expect(result.data).toHaveLength(20);
    });

    it("keeps the 5,000-game queue search under 150 ms at p95", async () => {
        const run = () =>
            service.findEntriesWithSummary(USER, EImporterSource.STEAM, {
                search: "gungeon",
                limit: 20,
            });

        for (let index = 0; index < 5; index++) await run();
        const samples: number[] = [];
        for (let index = 0; index < 100; index++) {
            const start = process.hrtime.bigint();
            await run();
            samples.push(Number(process.hrtime.bigint() - start) / 1_000_000);
        }

        const p95 = percentile(samples, 0.95);
        console.log(
            `5,000-game importer queue search p95 ${p95.toFixed(1)} ms over 100 runs`,
        );
        expect(p95).toBeLessThan(150);
    }, 300_000);
});
