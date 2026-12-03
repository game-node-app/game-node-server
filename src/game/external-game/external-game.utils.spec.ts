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
