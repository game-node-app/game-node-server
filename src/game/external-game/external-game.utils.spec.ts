import { existsSync } from "node:fs";
import { join } from "node:path";
import { EGameExternalGameCategory } from "../game-repository/game-repository.constants";
import {
    getIconNameForExternalGameCategory,
    getStoreAbbreviatedNameForExternalGameCategory,
    getStoreNameForExternalGameCategory,
    storeUrl,
} from "./external-game.utils";

test("Amazon Games has an icon and store names but no store URL", () => {
    const category = EGameExternalGameCategory.AmazonAdg;
    expect(getIconNameForExternalGameCategory(category)).toBe("amazongames");
    expect(getStoreNameForExternalGameCategory(category)).toBe("Amazon Games");
    expect(getStoreAbbreviatedNameForExternalGameCategory(category)).toBe(
        "Amazon",
    );
    expect(storeUrl(category, "amzn1.adg.product.a")).toBeNull();
});

test("existing categories keep their helpers", () => {
    expect(
        getIconNameForExternalGameCategory(EGameExternalGameCategory.Gog),
    ).toBe("gog");
    expect(
        getStoreNameForExternalGameCategory(EGameExternalGameCategory.Steam),
    ).toBe("Steam");
    expect(storeUrl(EGameExternalGameCategory.Steam, "412020")).toBe(
        "https://store.steampowered.com/app/412020",
    );
});

test("newly mapped external stores have icons and names", () => {
    const stores: Array<[EGameExternalGameCategory, string, string, string]> = [
        [EGameExternalGameCategory.AmazonAsin, "amazon", "Amazon", "Amazon"],
        [
            EGameExternalGameCategory.AmazonLuna,
            "amazonluna",
            "Amazon Luna",
            "Luna",
        ],
        [EGameExternalGameCategory.Apple, "apple", "App Store", "App Store"],
        [
            EGameExternalGameCategory.Youtube,
            "youtubegaming",
            "YouTube Gaming",
            "YouTube",
        ],
        [EGameExternalGameCategory.ItchIo, "itchio", "itch.io", "itch.io"],
        [
            EGameExternalGameCategory.Oculus,
            "metaquest",
            "Meta Quest Store",
            "Meta Quest",
        ],
        [EGameExternalGameCategory.Utomik, "utomik", "Utomik", "Utomik"],
        [
            EGameExternalGameCategory.Kartridge,
            "kartridge",
            "Kartridge",
            "Kartridge",
        ],
        [
            EGameExternalGameCategory.Gamejolt,
            "gamejolt",
            "Game Jolt",
            "Game Jolt",
        ],
        [
            EGameExternalGameCategory.FocusEntertainment,
            "focusentertainment",
            "Focus Entertainment",
            "Focus",
        ],
    ];

    for (const [category, icon, name, abbreviatedName] of stores) {
        expect(
            existsSync(join(process.cwd(), "public", "icons", `${icon}.png`)),
        ).toBe(true);
        expect(getIconNameForExternalGameCategory(category)).toBe(icon);
        expect(getStoreNameForExternalGameCategory(category)).toBe(name);
        expect(getStoreAbbreviatedNameForExternalGameCategory(category)).toBe(
            abbreviatedName,
        );
    }
});

test("RetroAchievements has icon, names and a store URL", () => {
    const category = EGameExternalGameCategory.RetroAchievements;
    expect(getIconNameForExternalGameCategory(category)).toBe(
        "retroachievements",
    );
    expect(getStoreNameForExternalGameCategory(category)).toBe(
        "RetroAchievements",
    );
    expect(getStoreAbbreviatedNameForExternalGameCategory(category)).toBe("RA");
    expect(storeUrl(category, "1441")).toBe(
        "https://retroachievements.org/game/1441",
    );
});
