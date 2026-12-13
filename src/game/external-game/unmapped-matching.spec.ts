import {
    classifyTitleMatch,
    mergeCandidates,
    normalizeTitle,
    type UnmappedCandidateDraft,
} from "./unmapped-matching.service";

test("normalizes case, accents and punctuation like the catalog search column", () => {
    expect(normalizeTitle("  Pokémon  ")).toBe("pokemon");
    expect(normalizeTitle("Tom Clancy's Rainbow Six: Siege")).toBe(
        "tom clancys rainbow six siege",
    );
    expect(normalizeTitle("S.T.A.L.K.E.R.")).toBe("s t a l k e r");
    expect(normalizeTitle("Hollow Knight")).toBe(
        normalizeTitle("HOLLOW KNIGHT"),
    );
    expect(normalizeTitle(null)).toBe("");
    expect(normalizeTitle("   ")).toBe("");
});

test("keeps edition suffixes part of the normalized title", () => {
    expect(normalizeTitle("Prey: Mooncrash")).not.toBe(normalizeTitle("Prey"));
});

test("classifies a hit by title, alternative title, then fuzzy", () => {
    expect(classifyTitleMatch("Hollow Knight", "hollow  knight!", [])).toBe(
        "title",
    );
    expect(
        classifyTitleMatch("Hollow Knight", "Silksong", ["Hollow Knight"]),
    ).toBe("alternative_title");
    expect(
        classifyTitleMatch("Hollow Knight", "Hollow", ["Something else"]),
    ).toBe("fuzzy_title");
});

test("merges duplicate candidates and orders them by match strength, owners and rating count", () => {
    const drafts: UnmappedCandidateDraft[] = [
        { gameId: 1, match: "fuzzy_title", ownersOwning: 0 },
        { gameId: 2, match: "library_overlap", ownersOwning: 3 },
        { gameId: 3, match: "alternative_title", ownersOwning: 0 },
        { gameId: 4, match: "title", ownersOwning: 1 },
        { gameId: 2, match: "fuzzy_title", ownersOwning: 5 },
        { gameId: 5, match: "library_overlap", ownersOwning: 2 },
        { gameId: 4, match: "library_overlap", ownersOwning: 0 },
        { gameId: 6, match: "fuzzy_title", ownersOwning: 0 },
    ];

    expect(mergeCandidates(drafts, new Map([[6, 2036]]))).toEqual([
        { gameId: 4, match: "title", ownersOwning: 1 },
        { gameId: 3, match: "alternative_title", ownersOwning: 0 },
        { gameId: 2, match: "library_overlap", ownersOwning: 5 },
        { gameId: 5, match: "library_overlap", ownersOwning: 2 },
        { gameId: 6, match: "fuzzy_title", ownersOwning: 0 },
        { gameId: 1, match: "fuzzy_title", ownersOwning: 0 },
    ]);
});
