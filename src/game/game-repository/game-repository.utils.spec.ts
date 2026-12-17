import { existsSync } from "node:fs";
import { join } from "node:path";
import { PlatformToIconMap } from "./game-repository.constants";
import {
    getIconNameForPlatformAbbreviation,
    getIconNamesForPlatformAbbreviations,
} from "./game-repository.utils";

test("every mapped platform icon exists in public/icons", () => {
    for (const iconName of Object.keys(PlatformToIconMap)) {
        expect(
            existsSync(
                join(process.cwd(), "public", "icons", `${iconName}.png`),
            ),
        ).toBe(true);
    }
});

test("platform identifiers map to a single icon", () => {
    const seen = new Set<string>();
    for (const platforms of Object.values(PlatformToIconMap)) {
        for (const platform of platforms) {
            expect(seen.has(platform)).toBe(false);
            seen.add(platform);
        }
    }
});

test("previously missing and null-abbreviation platforms are mapped", () => {
    expect(getIconNameForPlatformAbbreviation("Mac")).toBe("mac");
    expect(getIconNameForPlatformAbbreviation("Switch 2")).toBe("nswitch2");
    expect(getIconNameForPlatformAbbreviation("Sega CD")).toBe("sega");
    expect(getIconNameForPlatformAbbreviation("Genesis/MegaDrive")).toBe(
        "genesis",
    );
    expect(getIconNameForPlatformAbbreviation("Nintendo DSi")).toBe("nds");
    expect(getIconNameForPlatformAbbreviation("Oculus Quest")).toBe(
        "metaquest",
    );
    expect(getIconNamesForPlatformAbbreviations(["Mac", "Switch 2"])).toEqual([
        "mac",
        "nswitch2",
    ]);
});
