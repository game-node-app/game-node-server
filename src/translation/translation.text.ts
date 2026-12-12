import { createHash } from "node:crypto";
import { SUPPORTED_LOCALES } from "./translation.registry";
import type { SupportedLocale } from "./translation.registry";

// A tag ends at the first `>` outside a quoted attribute value.
const TAG = /<\/?[A-Za-z](?:[^>"']|"[^"]*"|'[^']*')*>/g;
// A complete tag, or the start of one whose quote or `>` never closes, so it can't hide inside text.
const TAG_OR_OPENING = /<\/?[A-Za-z](?:[^>"']|"[^"]*"|'[^']*')*>|<\/?[A-Za-z]/g;
const WHITESPACE_ENTITY =
    /&(?:nbsp|ensp|emsp|thinsp|#160|#8194|#8195|#8201|#x0*a0);/gi;
const CODE_FENCE = /^```[^\n]*\n([\s\S]*?)\n?```$/;

export type NormalizedLanguage = "pt" | "en" | "other";

export function hasVisibleText(text: string | null | undefined): boolean {
    if (text == null) return false;
    return (
        text.replace(TAG, "").replace(WHITESPACE_ENTITY, "").trim().length > 0
    );
}

export function sha256Hex(text: string): string {
    return createHash("sha256").update(text, "utf8").digest("hex");
}

export function tagSignature(text: string): string[] {
    return text.match(TAG_OR_OPENING) ?? [];
}

export function primaryLanguageSubtag(
    language: string | null | undefined,
): string | undefined {
    return language?.trim().toLowerCase().split(/[-_]/)[0] || undefined;
}

export function normalizeLanguage(
    language: string | null | undefined,
): NormalizedLanguage {
    const primary = primaryLanguageSubtag(language);
    if (primary === "pt") return "pt";
    if (primary === "en") return "en";
    return "other";
}

export function normalizeKeepOriginalLanguages(
    codes: readonly string[],
): string[] {
    const primarySubtags = codes
        .map(primaryLanguageSubtag)
        .filter((code): code is string => code !== undefined);
    return [...new Set(primarySubtags)];
}

export function targetLocalesFor(
    language: NormalizedLanguage,
): SupportedLocale[] {
    return SUPPORTED_LOCALES.filter(
        (locale) => normalizeLanguage(locale) !== language,
    );
}

/** Returns the inner text when the whole output is one fenced block. */
export function stripCodeFence(text: string): string {
    const match = text.trim().match(CODE_FENCE);
    return match ? match[1] : text;
}
