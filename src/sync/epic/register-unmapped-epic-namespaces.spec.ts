import { EGameExternalGameCategory } from "../../game/game-repository/game-repository.constants";
import { registerUnmappedEpicNamespaces } from "./register-unmapped-epic-namespaces";

test("registers Epic namespaces on PC and skips catalog titles that are already named", async () => {
    const registerUnmappedGames = jest.fn();
    const getCatalogTitle = jest.fn().mockResolvedValue("Orphan Game");
    await registerUnmappedEpicNamespaces(
        {
            findNamedUnmappedUids: jest
                .fn()
                .mockResolvedValue(new Set(["known"])),
            registerUnmappedGames,
        } as any,
        { getCatalogTitle } as any,
        "user",
        "account",
        [{ namespace: "orphan", appName: "x", catalogItemId: "c1" } as any],
        ["orphan", "known"],
    );

    expect(getCatalogTitle).toHaveBeenCalledTimes(1);
    expect(getCatalogTitle).toHaveBeenCalledWith("user", "account", "orphan", [
        "c1",
    ]);
    expect(registerUnmappedGames).toHaveBeenCalledWith(
        EGameExternalGameCategory.EpicGamesNamespace,
        [
            {
                sourceUid: "orphan",
                platforms: ["PC"],
                name: "Orphan Game",
            },
            {
                sourceUid: "known",
                platforms: ["PC"],
                name: undefined,
            },
        ],
        "user",
    );
});
