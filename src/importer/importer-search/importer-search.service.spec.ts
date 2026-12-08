import { ImporterSearchService } from "./importer-search.service";

function buildRepository(rowsByCall: { id: number | string }[][]) {
    const calls: { gameIds: number[]; needle: string }[] = [];
    let call = 0;
    const builder = {
        select: () => builder,
        leftJoin: () => builder,
        where: (_sql: string, params: { gameIds: number[] }) => {
            calls.push({ gameIds: params.gameIds, needle: "" });
            return builder;
        },
        andWhere: (_sql: string, params: { needle: string }) => {
            calls[calls.length - 1].needle = params.needle;
            return builder;
        },
        distinct: () => builder,
        getRawMany: async () => rowsByCall[call++] ?? [],
    };
    return {
        repository: { createQueryBuilder: () => builder },
        calls,
    };
}

const items = [
    { id: 1, gameId: 10, name: null },
    { id: 2, gameId: 20, name: "Mapping-only name" },
    { id: 3, gameId: 30, name: null },
];

test("matches catalog ids even when the provider mapping has no name", async () => {
    const { repository, calls } = buildRepository([[{ id: 10 }, { id: 30 }]]);
    const service = new ImporterSearchService(repository as any);

    const result = await service.search(items as any, "Enter the Gungeon");

    expect(result.map((item) => item.id)).toEqual([1, 3]);
    expect(calls).toEqual([
        { gameIds: [10, 20, 30], needle: "%Enter the Gungeon%" },
    ]);
});

test("normalizes the query like library search and accepts string ids", async () => {
    const { repository, calls } = buildRepository([[{ id: "20" }]]);
    const service = new ImporterSearchService(repository as any);

    const result = await service.search(
        items as any,
        "Pokémon: Let’s Go, Pikachu!",
    );

    expect(result.map((item) => item.id)).toEqual([2]);
    expect(calls[0].needle).toBe("%Pokemon Lets Go Pikachu%");
});

test("returns nothing without querying when the query has no searchable characters", async () => {
    const { repository } = buildRepository([]);
    const createQueryBuilder = jest.spyOn(repository, "createQueryBuilder");
    const service = new ImporterSearchService(repository as any);

    await expect(service.search(items as any, "  !!!  ")).resolves.toEqual([]);
    expect(createQueryBuilder).not.toHaveBeenCalled();
});

test("chunks large queues", async () => {
    const queue = Array.from({ length: 2500 }, (_, index) => ({
        id: index,
        gameId: index + 1,
    }));
    const { repository, calls } = buildRepository([[], [], []]);
    const service = new ImporterSearchService(repository as any);

    await service.search(queue as any, "game");

    expect(calls.map((call) => call.gameIds.length)).toEqual([1000, 1000, 500]);
});
