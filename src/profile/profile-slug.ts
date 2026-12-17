/** Username rule shared by profile creation and the live availability check. */
export const PROFILE_USERNAME_MIN_LENGTH = 3;
export const PROFILE_USERNAME_MAX_LENGTH = 20;

/**
 * Public profile addresses live at the site root (`gamenode.app/:slug`), so these paths can never
 * be a username.
 */
export const RESERVED_PROFILE_SLUGS: ReadonlySet<string> = new Set([
    "404",
    "500",
    "503",
    "about",
    "achievements",
    "activity",
    "admin",
    "api",
    "auth",
    "awards",
    "blog",
    "captures",
    "company",
    "connections",
    "daily",
    "explore",
    "favicon",
    "feats",
    "font",
    "franchise",
    "game",
    "games",
    "guild",
    "help",
    "home",
    "icons",
    "img",
    "importer",
    "index",
    "invite",
    "library",
    "login",
    "logout",
    "m",
    "mcp",
    "me",
    "notifications",
    "oauth",
    "posts",
    "preferences",
    "premium",
    "privacy",
    "profile",
    "recap",
    "robots",
    "search",
    "settings",
    "signin",
    "signup",
    "sitemap",
    "static",
    "support",
    "supporter",
    "tos",
    "user",
    "users",
    "web",
    "wizard",
    "wrapped",
    "www",
    "_next",
    "en",
    "pt",
    "pt-br",
    "gamenode",
    "null",
    "undefined",
]);

/** Public profile address of a username; null when no latin character is left (`日本語`). */
export function toProfileSlug(username: string): string | null {
    const slug = username
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "");

    return slug.length > 0 ? slug : null;
}

export function isReservedProfileSlug(slug: string | null): boolean {
    return slug !== null && RESERVED_PROFILE_SLUGS.has(slug);
}
