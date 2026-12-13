import {
    isReservedProfileSlug,
    RESERVED_PROFILE_SLUGS,
    toProfileSlug,
} from "./profile-slug";

describe("profile slug", () => {
    it.each([
        ["Cassio", "cassio"],
        ["Cássio Silva", "cassio-silva"],
        ["João_Pedro-99", "joao_pedro-99"],
        ["  spaced   out  ", "spaced-out"],
        ["--dashes--", "dashes"],
        ["a.b/c", "a-b-c"],
        ["Player One!", "player-one"],
        ["日本語", null],
        ["!!!", null],
        ["", null],
    ])("normalises %s to %s", (username, expected) => {
        expect(toProfileSlug(username)).toBe(expected);
    });

    it.each(["admin", "me", "pt-br", "gamenode", "_next", "404"])(
        "keeps %s reserved",
        (slug) => {
            expect(isReservedProfileSlug(slug)).toBe(true);
        },
    );

    it("lets a username that is not in the list through", () => {
        expect(isReservedProfileSlug("cassio")).toBe(false);
        expect(isReservedProfileSlug(null)).toBe(false);
        expect(RESERVED_PROFILE_SLUGS.size).toBeGreaterThan(50);
    });

    it("expands 20 ligature characters past the 20-character username", () => {
        const slug = toProfileSlug("ﬃ".repeat(20));

        // NFKD turns one ligature into three ASCII characters.
        expect(slug).toBe("ffi".repeat(20));
        expect(slug).toHaveLength(60);
    });
});
