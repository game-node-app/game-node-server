import { Repository } from "typeorm";
import { GameCoverService } from "./game-cover.service";
import { Game } from "../game-repository/entities/game.entity";
import { GameCoverOption } from "./entities/game-cover-option.entity";
import { UserGameCover } from "./entities/user-game-cover.entity";
import { Profile } from "../../profile/entities/profile.entity";
import { LibraryAccessService } from "../../libraries/library-access.service";
import {
    LibraryAudience,
    LibraryVisibility,
} from "../../libraries/library-visibility.constants";
import { CustomCoverMode } from "./game-cover.constants";

function makeGame(id: number, defaultImageId = `default-${id}`): Game {
    return {
        id,
        cover: {
            id: id * 10,
            imageId: defaultImageId,
            url: `https://images.test/${defaultImageId}.jpg`,
        },
    } as unknown as Game;
}

function makeChoice(
    userId: string,
    gameId: number,
    imageId: string,
): UserGameCover {
    return {
        userId,
        gameId,
        coverOptionId: gameId * 100,
        coverOption: {
            id: gameId * 100,
            igdbId: gameId * 1000,
            imageId,
            url: `https://images.test/${imageId}.jpg`,
            width: 264,
            height: 352,
            alphaChannel: false,
            animated: false,
            checksum: `chk-${imageId}`,
        },
    } as unknown as UserGameCover;
}

describe("GameCoverService.applyEffectiveCovers library visibility", () => {
    function build(options: {
        viewerMode?: CustomCoverMode;
        choices?: UserGameCover[];
        access?: {
            audience: LibraryAudience;
            libraryVisibility: LibraryVisibility;
            canViewLibrary: boolean;
            visibleEntryLevels: LibraryVisibility[];
        };
        hiddenGameIds?: number[];
    }) {
        const choiceFind = jest.fn(async () => options.choices ?? []);
        const profileFindOneBy = jest.fn(async () =>
            options.viewerMode
                ? ({ customCoverMode: options.viewerMode } as Profile)
                : null,
        );
        const resolve = jest.fn(
            async () =>
                options.access ?? {
                    audience: LibraryAudience.Everyone,
                    libraryVisibility: LibraryVisibility.Public,
                    canViewLibrary: true,
                    visibleEntryLevels: [LibraryVisibility.Public],
                },
        );
        const hiddenGameIds = jest.fn(async () => options.hiddenGameIds ?? []);

        const service = new GameCoverService(
            {} as Repository<Game>,
            {} as Repository<GameCoverOption>,
            { find: choiceFind } as unknown as Repository<UserGameCover>,
            { findOneBy: profileFindOneBy } as unknown as Repository<Profile>,
            {
                resolve,
                hiddenGameIds,
            } as unknown as LibraryAccessService,
        );

        return { service, choiceFind, resolve, hiddenGameIds };
    }

    it("hides owner custom covers when the owner's library is private", async () => {
        const { service, choiceFind } = build({
            choices: [makeChoice("owner-1", 10, "owner-secret-cover")],
            access: {
                audience: LibraryAudience.Everyone,
                libraryVisibility: LibraryVisibility.Private,
                canViewLibrary: false,
                visibleEntryLevels: [],
            },
        });

        const [resolved] = await service.applyEffectiveCovers(
            [makeGame(10)],
            undefined,
            "owner-1",
        );

        expect(resolved.cover?.imageId).toBe("default-10");
        expect(choiceFind).not.toHaveBeenCalled();
    });

    it("hides owner custom covers from non-followers on a followers-only library", async () => {
        const { service, choiceFind } = build({
            viewerMode: CustomCoverMode.Any,
            choices: [makeChoice("owner-1", 10, "owner-followers-cover")],
            access: {
                audience: LibraryAudience.Everyone,
                libraryVisibility: LibraryVisibility.Followers,
                canViewLibrary: false,
                visibleEntryLevels: [],
            },
        });

        const [resolved] = await service.applyEffectiveCovers(
            [makeGame(10)],
            "stranger-1",
            "owner-1",
        );

        expect(resolved.cover?.imageId).toBe("default-10");
        expect(choiceFind).not.toHaveBeenCalled();
    });

    it("hides custom covers only for entries the viewer cannot see in an accessible library", async () => {
        const { service, hiddenGameIds } = build({
            choices: [
                makeChoice("owner-1", 10, "owner-public-cover"),
                makeChoice("owner-1", 20, "owner-private-entry-cover"),
            ],
            access: {
                audience: LibraryAudience.Everyone,
                libraryVisibility: LibraryVisibility.Public,
                canViewLibrary: true,
                visibleEntryLevels: [LibraryVisibility.Public],
            },
            hiddenGameIds: [20],
        });

        const resolved = await service.applyEffectiveCovers(
            [makeGame(10), makeGame(20)],
            undefined,
            "owner-1",
        );

        expect(resolved[0].cover?.imageId).toBe("owner-public-cover");
        expect(resolved[1].cover?.imageId).toBe("default-20");
        expect(hiddenGameIds).toHaveBeenCalledWith(
            "owner-1",
            [LibraryVisibility.Public],
            [10, 20],
        );
    });

    it("keeps viewer choices in prefer_yours mode when the owner's library is hidden", async () => {
        const { service } = build({
            viewerMode: CustomCoverMode.PreferYours,
            choices: [
                makeChoice("viewer-1", 10, "viewer-cover"),
                makeChoice("owner-1", 20, "owner-secret-cover"),
            ],
            access: {
                audience: LibraryAudience.Everyone,
                libraryVisibility: LibraryVisibility.Private,
                canViewLibrary: false,
                visibleEntryLevels: [],
            },
        });

        const resolved = await service.applyEffectiveCovers(
            [makeGame(10), makeGame(20)],
            "viewer-1",
            "owner-1",
        );

        expect(resolved[0].cover?.imageId).toBe("viewer-cover");
        expect(resolved[1].cover?.imageId).toBe("default-20");
    });

    it("skips visibility lookups when the owner views their own covers", async () => {
        const { service, resolve, hiddenGameIds } = build({
            viewerMode: CustomCoverMode.Any,
            choices: [makeChoice("owner-1", 10, "own-cover")],
        });

        const [resolved] = await service.applyEffectiveCovers(
            [makeGame(10)],
            "owner-1",
            "owner-1",
        );

        expect(resolved.cover?.imageId).toBe("own-cover");
        expect(resolve).not.toHaveBeenCalled();
        expect(hiddenGameIds).not.toHaveBeenCalled();
    });
});
