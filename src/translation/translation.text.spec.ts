import {
    hasVisibleText,
    normalizeKeepOriginalLanguages,
    normalizeLanguage,
    primaryLanguageSubtag,
    sha256Hex,
    stripCodeFence,
    tagSignature,
    targetLocalesFor,
} from "./translation.text";

describe("translation.text", () => {
    describe("hasVisibleText", () => {
        it("rejects null, empty and whitespace-only text", () => {
            expect(hasVisibleText(null)).toBe(false);
            expect(hasVisibleText(undefined)).toBe(false);
            expect(hasVisibleText("")).toBe(false);
            expect(hasVisibleText("  \n\t ")).toBe(false);
        });

        it("rejects an image-only post", () => {
            expect(
                hasVisibleText(
                    '<p><img src="https://example.com/a.png" alt=""></p><p>&nbsp;</p>',
                ),
            ).toBe(false);
        });

        it("accepts text next to markup", () => {
            expect(hasVisibleText("<p>Olá&nbsp;mundo</p>")).toBe(true);
        });

        it("treats a quoted > as part of the tag", () => {
            expect(hasVisibleText('<p><img alt="x > y"></p>')).toBe(false);
        });

        it("keeps plain-text angle-bracket spans visible", () => {
            expect(hasVisibleText("< 100 horas jogadas >")).toBe(true);
        });
    });

    describe("sha256Hex", () => {
        it("hashes the UTF-8 text as lowercase hex", () => {
            expect(sha256Hex("abc")).toBe(
                "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            );
        });
    });

    describe("tagSignature", () => {
        it("returns tags with their attributes", () => {
            expect(tagSignature('<p>Hi</p><a href="/x">link</a>')).toEqual([
                "<p>",
                "</p>",
                '<a href="/x">',
                "</a>",
            ]);
        });

        it("changes when the model corrupts a closing tag", () => {
            const source = "<p>Olá</p>";
            const corrupted = '<p>Hello \\"\\p>';
            expect(tagSignature(corrupted)).not.toEqual(tagSignature(source));
        });

        it("changes when a plain-text bio gains a tag", () => {
            const source = "Jogo desde 1998.";
            const corrupted = "<script>alert(1)</script>";
            expect(tagSignature(source)).toEqual([]);
            expect(tagSignature(corrupted)).not.toEqual(tagSignature(source));
        });

        it.each([
            [
                '<a title="1 > 0">Oi</a>',
                '<a title="1 > 0" href="/changed">Hi</a>',
            ],
            [
                "<a title='1 > 0'>Oi</a>",
                "<a title='1 > 0' onclick='x()'>Hi</a>",
            ],
        ])(
            "changes when an attribute is added after a quoted >",
            (source, output) => {
                expect(tagSignature(output)).not.toEqual(tagSignature(source));
            },
        );

        it("changes when the output opens a tag whose quote never closes", () => {
            expect(tagSignature('<a title="x" href="/c>y</a>')).not.toEqual(
                tagSignature("y</a>"),
            );
        });
    });

    describe("primaryLanguageSubtag", () => {
        it("returns the lowercase primary subtag", () => {
            expect(primaryLanguageSubtag("pt-BR")).toBe("pt");
            expect(primaryLanguageSubtag(" ES ")).toBe("es");
            expect(primaryLanguageSubtag("zh_Hans_CN")).toBe("zh");
            expect(primaryLanguageSubtag("fil")).toBe("fil");
        });

        it("returns undefined for empty or missing input", () => {
            expect(primaryLanguageSubtag(null)).toBeUndefined();
            expect(primaryLanguageSubtag(undefined)).toBeUndefined();
            expect(primaryLanguageSubtag("")).toBeUndefined();
            expect(primaryLanguageSubtag("  ")).toBeUndefined();
        });
    });

    describe("normalizeLanguage", () => {
        it("normalizes by primary subtag, case-insensitively", () => {
            expect(normalizeLanguage("pt-BR")).toBe("pt");
            expect(normalizeLanguage(" PT ")).toBe("pt");
            expect(normalizeLanguage("en-US")).toBe("en");
            expect(normalizeLanguage("es")).toBe("other");
            expect(normalizeLanguage(null)).toBe("other");
        });
    });

    describe("normalizeKeepOriginalLanguages", () => {
        it("keeps lowercase primary subtags in first-seen order", () => {
            expect(
                normalizeKeepOriginalLanguages([
                    "pt-BR",
                    "ES",
                    "pt",
                    "zh-Hans-CN",
                    "fil",
                ]),
            ).toEqual(["pt", "es", "zh", "fil"]);
        });

        it("returns an empty array for no codes", () => {
            expect(normalizeKeepOriginalLanguages([])).toEqual([]);
        });

        it("trims whitespace and drops blank codes", () => {
            expect(
                normalizeKeepOriginalLanguages([" PT ", "", "  ", "_", "pt"]),
            ).toEqual(["pt"]);
        });
    });

    describe("targetLocalesFor", () => {
        it("targets only the locale whose language differs", () => {
            expect(targetLocalesFor(normalizeLanguage("pt-BR"))).toEqual([
                "en",
            ]);
            expect(targetLocalesFor(normalizeLanguage("en"))).toEqual([
                "pt-BR",
            ]);
            expect(targetLocalesFor(normalizeLanguage("es"))).toEqual([
                "en",
                "pt-BR",
            ]);
        });
    });

    describe("stripCodeFence", () => {
        it("removes a single surrounding fence", () => {
            expect(stripCodeFence("```ts\nOlá\n```")).toBe("Olá");
            expect(stripCodeFence("```\nOlá\n```")).toBe("Olá");
        });

        it("leaves unfenced or partly fenced output alone", () => {
            expect(stripCodeFence("Olá")).toBe("Olá");
            expect(stripCodeFence("```\nOlá\n```\nmais texto")).toBe(
                "```\nOlá\n```\nmais texto",
            );
        });
    });
});
