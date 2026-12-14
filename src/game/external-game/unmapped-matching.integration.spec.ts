import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import { createNotificationTestDataSource } from "../../../test/notifications/notification-test-harness";
import { Profile } from "../../profile/entities/profile.entity";
import { Library } from "../../libraries/entities/library.entity";
import { SearchService } from "../../search/search.service";
import { EGameExternalGameCategory } from "../game-repository/game-repository.constants";
import { UnmappedExternalGame } from "./entity/unmapped-external-game.entity";
import { UnmappedExternalGameOwner } from "./entity/unmapped-external-game-owner.entity";
import { UnmappedExternalGameDto } from "./dto/find-unmapped-external-games.dto";
import { UnmappedMatchingService } from "./unmapped-matching.service";

jest.setTimeout(120_000);

const Steam = EGameExternalGameCategory.Steam;
const Gog = EGameExternalGameCategory.Gog;

describe("unmapped matching context (MySQL)", () => {
    let source: DataSource;
    // Unique per run keeps the shared test database free of cross-run state.
    const run = randomUUID().slice(0, 8);
    const gameBase = 5_000_000_000 + Number.parseInt(run, 16);
    const users: string[] = [];
    const entryIds: number[] = [];
    const gameIds: number[] = [];
    const mappingIds: number[] = [];
    const alternativeNameIds: number[] = [];
    const platformIds: number[] = [];

    beforeAll(async () => {
        source = await createNotificationTestDataSource();
    }, 120000);

    afterAll(async () => {
        if (!source?.isInitialized) return;
        if (users.length) {
            await source.query(
                "DELETE FROM collection_entry WHERE libraryUserId IN (?)",
                [users],
            );
            await source.query("DELETE FROM library WHERE userId IN (?)", [
                users,
            ]);
            await source.query("DELETE FROM profile WHERE userId IN (?)", [
                users,
            ]);
        }
        if (entryIds.length)
            await source.query(
                "DELETE FROM unmapped_external_game WHERE id IN (?)",
                [entryIds],
            );
        if (mappingIds.length)
            await source.query(
                "DELETE FROM game_external_game WHERE id IN (?)",
                [mappingIds],
            );
        if (alternativeNameIds.length)
            await source.query(
                "DELETE FROM game_alternative_name WHERE id IN (?)",
                [alternativeNameIds],
            );
        if (gameIds.length)
            await source.query(
                "DELETE FROM game_platform_games_game WHERE gameId IN (?)",
                [gameIds],
            );
        if (platformIds.length)
            await source.query("DELETE FROM game_platform WHERE id IN (?)", [
                platformIds,
            ]);
        if (gameIds.length)
            await source.query("DELETE FROM game WHERE id IN (?)", [gameIds]);
        await source.destroy();
    });

    async function user() {
        const userId = randomUUID();
        users.push(userId);
        await source
            .getRepository(Profile)
            .insert({ userId, username: `um_${userId.slice(0, 12)}` });
        await source.getRepository(Library).insert({ userId });
        return userId;
    }

    async function game(
        id: number,
        name: string,
        category: number,
        firstReleaseDate: string | null,
    ) {
        gameIds.push(id);
        await source.query(
            "INSERT INTO game (id, name, slug, category, firstReleaseDate) VALUES (?, ?, ?, ?, ?)",
            [id, name, `${run}-${id}`, category, firstReleaseDate],
        );
    }

    async function entry(
        name: string | null,
        category = Steam,
        isActive = true,
        platforms: string | null = null,
    ) {
        const sourceUid = `${run}-${randomUUID().slice(0, 8)}`;
        const { identifiers } = await source
            .getRepository(UnmappedExternalGame)
            .insert({ sourceUid, category, name, platforms, isActive });
        const id = identifiers[0].id as number;
        entryIds.push(id);
        return { id, sourceUid, category, name, platforms };
    }

    async function addPlatform(gameId: number, name: string) {
        const id = gameBase + 1000 + platformIds.length;
        platformIds.push(id);
        await source.query(
            "INSERT INTO game_platform (id, name) VALUES (?, ?)",
            [id, name],
        );
        await source.query(
            "INSERT INTO game_platform_games_game (gameId, gamePlatformId) VALUES (?, ?)",
            [gameId, id],
        );
    }

    async function addOwners(entryId: number, ownerIds: string[]) {
        for (const userId of ownerIds)
            await source
                .getRepository(UnmappedExternalGameOwner)
                .insert({ unmappedExternalGameId: entryId, userId });
    }

    async function addLibraryGame(userId: string, gameId: number) {
        await source.query(
            "INSERT INTO collection_entry (id, gameId, libraryUserId, status) VALUES (?, ?, ?, 'finished')",
            [randomUUID(), gameId, userId],
        );
    }

    async function addMapping(
        gameId: number,
        uid: string,
        category = Steam,
        origin = "curated",
    ) {
        const id = gameBase + 100 + mappingIds.length;
        mappingIds.push(id);
        await source.query(
            "INSERT INTO game_external_game (id, uid, category, gameId, origin) VALUES (?, ?, ?, ?, ?)",
            [id, uid, category, gameId, origin],
        );
    }

    async function addAlternativeName(gameId: number, name: string) {
        const id = gameBase + 500 + alternativeNameIds.length;
        alternativeNameIds.push(id);
        await source.query(
            "INSERT INTO game_alternative_name (id, gameId, name) VALUES (?, ?, ?)",
            [id, gameId, name],
        );
    }

    function asDto(
        stored: Awaited<ReturnType<typeof entry>>,
        ownerCount: number,
    ): UnmappedExternalGameDto {
        return { ...stored, ownerCount };
    }

    function searchStub(
        itemsFor: (query: string) => { id: number; name: string }[],
    ) {
        return {
            searchGames: jest.fn(async ({ query }: { query: string }) => ({
                data: { items: itemsFor(query) },
            })),
        } as unknown as SearchService;
    }

    test("suggests title, alternative, library and fuzzy candidates with owners and mappings", async () => {
        const title = `Hollow Knight ${run}`;
        const altName = `Hollow Knight Alt ${run}`;
        const fuzzyName = `Unrelated Game ${run}`;
        const ownedName = `Owned Catalog Game ${run}`;
        const [titleGame, altGame, fuzzyGame, ownedGame] = [
            gameBase + 1,
            gameBase + 2,
            gameBase + 3,
            gameBase + 4,
        ];
        await game(titleGame, title, 9, "2017-02-24");
        await game(altGame, altName, 0, null);
        await game(fuzzyGame, fuzzyName, 0, null);
        await game(ownedGame, ownedName, 0, "2001-11-15");
        await addAlternativeName(altGame, title);
        await addPlatform(titleGame, "Nintendo Switch");
        await addPlatform(titleGame, "PC");
        await addPlatform(altGame, "PC");
        const owners = [await user(), await user(), await user()];
        const stored = await entry(title);
        await addOwners(stored.id, owners);
        await addLibraryGame(owners[0], ownedGame);
        await addLibraryGame(owners[1], ownedGame);
        const mappingUid = `steam-${run}`;
        await addMapping(ownedGame, mappingUid);

        const search = searchStub(() => [
            { id: titleGame, name: title },
            { id: altGame, name: altName },
            { id: fuzzyGame, name: fuzzyName },
        ]);
        const service = new UnmappedMatchingService(source, search);

        const contexts = await service.getEntryContexts([asDto(stored, 3)]);
        const context = contexts.get(stored.id)!;
        expect(
            context.suggestedGames.map((c) => [
                c.id,
                c.match,
                c.ownersOwning,
                c.ownerCount,
            ]),
        ).toEqual([
            [titleGame, "title", 0, 3],
            [altGame, "alternative_title", 0, 3],
            [ownedGame, "library_overlap", 2, 3],
            [fuzzyGame, "fuzzy_title", 0, 3],
        ]);
        expect(context.suggestedGames[0]).toMatchObject({
            name: title,
            firstReleaseYear: 2017,
            category: "Remaster",
        });
        expect(context.suggestedGames.map((c) => [c.id, c.platforms])).toEqual([
            [titleGame, ["Nintendo Switch", "PC"]],
            [altGame, ["PC"]],
            [ownedGame, []],
            [fuzzyGame, []],
        ]);
        expect(
            context.suggestedGames.find((c) => c.id === ownedGame)
                ?.externalMappings,
        ).toEqual([
            {
                category: "Steam",
                sourceId: mappingUid,
                storeUrl: `https://store.steampowered.com/app/${mappingUid}`,
                origin: "curated",
            },
        ]);
        expect(context.siblingEntries).toEqual([]);
        expect(context.dismissedEntries).toEqual([]);
        expect(search.searchGames).toHaveBeenCalledWith({
            query: title,
            limit: 10,
        });
    });

    test("caps the suggested games at five per entry", async () => {
        const title = `Cap Game ${run}`;
        const hitIds = [1, 2, 3, 4, 5, 6, 7].map(
            (offset) => gameBase + 10 + offset,
        );
        for (const [index, id] of hitIds.entries())
            await game(id, `Cap Hit ${index} ${run}`, 0, null);
        const stored = await entry(title);

        const service = new UnmappedMatchingService(
            source,
            searchStub(() =>
                hitIds.map((id) => ({ id, name: `Cap Hit ${run}` })),
            ),
        );

        const context = (
            await service.getEntryContexts([asDto(stored, 0)])
        ).get(stored.id)!;
        expect(context.suggestedGames.map((c) => c.id)).toEqual(
            hitIds.slice(0, 5),
        );
    });

    test("lists cross-category siblings and dismissed entries with their platforms, and empty lists without a name", async () => {
        const title = `Prey ${run}`;
        const stored = await entry(title, Steam, true, "Game Boy Advance");
        const sibling = await entry(title, Gog, true, "SNES");
        await entry(title, Steam);
        const dismissed = await entry(title, Steam, false, "PS4");
        await entry(`Other Game ${run}`, Steam);
        const nameless = await entry(null);

        const search = searchStub(() => []);
        const service = new UnmappedMatchingService(source, search);

        const contexts = await service.getEntryContexts([
            asDto(stored, 0),
            asDto(nameless, 0),
        ]);
        const context = contexts.get(stored.id)!;
        expect(context.siblingEntries.map((e) => e.id)).toEqual([sibling.id]);
        expect(context.dismissedEntries.map((e) => e.id)).toEqual([
            dismissed.id,
        ]);
        expect(context.siblingEntries[0]).toMatchObject({
            sourceUid: sibling.sourceUid,
            category: "Gog",
            name: title,
            platforms: "SNES",
        });
        expect(context.dismissedEntries[0]).toMatchObject({
            sourceUid: dismissed.sourceUid,
            platforms: "PS4",
        });
        expect(contexts.get(nameless.id)).toEqual({
            suggestedGames: [],
            siblingEntries: [],
            dismissedEntries: [],
        });
        expect(search.searchGames).toHaveBeenCalledTimes(1);
    });

    test("skips owner overlap outside the 2-200 owner window", async () => {
        const title = `Single Owner ${run}`;
        const ownedGame = gameBase + 20;
        await game(ownedGame, `Single Owned ${run}`, 0, null);
        const stored = await entry(title);
        const owner = await user();
        await addOwners(stored.id, [owner]);
        await addLibraryGame(owner, ownedGame);

        const service = new UnmappedMatchingService(
            source,
            searchStub(() => []),
        );

        const context = (
            await service.getEntryContexts([asDto(stored, 1)])
        ).get(stored.id)!;
        expect(context.suggestedGames).toEqual([]);
    });

    test("a failing search still returns owner and sibling evidence", async () => {
        const title = `Degraded ${run}`;
        const ownedGame = gameBase + 30;
        await game(ownedGame, `Degraded Owned ${run}`, 0, null);
        const stored = await entry(title);
        const sibling = await entry(title, Gog);
        const owners = [await user(), await user()];
        await addOwners(stored.id, owners);
        for (const owner of owners) await addLibraryGame(owner, ownedGame);

        const service = new UnmappedMatchingService(source, {
            searchGames: jest.fn(async () => {
                throw new Error("manticore down");
            }),
        } as unknown as SearchService);

        const context = (
            await service.getEntryContexts([asDto(stored, 2)])
        ).get(stored.id)!;
        expect(
            context.suggestedGames.map((c) => [
                c.id,
                c.match,
                c.ownersOwning,
                c.ownerCount,
            ]),
        ).toEqual([[ownedGame, "library_overlap", 2, 2]]);
        expect(context.siblingEntries.map((e) => e.id)).toEqual([sibling.id]);
        expect(context.dismissedEntries).toEqual([]);
    });
});
