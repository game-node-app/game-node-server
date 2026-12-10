import { MATURE_THEME_ID } from "../../game-filter/game-filter.constants";
import { EGameCategory } from "../game-repository.constants";

/** Categories a company or franchise page lists and counts (design D3). */
const ELIGIBLE_GAME_CATEGORIES = [
    EGameCategory.Main,
    EGameCategory.StandaloneExpansion,
    EGameCategory.Remake,
    EGameCategory.Remaster,
    EGameCategory.ExpandedGame,
];

/**
 * Eligibility fragment shared by every catalog page read, so totals always match the lists.
 * Placeholders: one per eligible category, then `MATURE_THEME_ID`.
 */
const ELIGIBLE_GAME_SQL = `game.category IN (${ELIGIBLE_GAME_CATEGORIES.map(() => "?").join(", ")})
    AND NOT EXISTS (SELECT 1 FROM game_themes_game_theme mature WHERE mature.gameId = game.id AND mature.gameThemeId = ?)`;

const ELIGIBLE_GAME_PARAMS = [...ELIGIBLE_GAME_CATEGORIES, MATURE_THEME_ID];

/** Combined rating count first, then newest release with unknown dates last, then ID. */
const GAME_PAGE_ORDER_SQL = `COALESCE(game.totalRatingCount, game.aggregatedRatingCount, 0) DESC,
    game.firstReleaseDate IS NULL,
    game.firstReleaseDate DESC,
    game.id DESC`;

enum CatalogPageCompanyRole {
    Developer = "developer",
    Publisher = "publisher",
    Any = "any",
}

/** Porting and supporting rows are left out of every role, as on the game page today. */
const COMPANY_ROLE_SQL: Record<CatalogPageCompanyRole, string> = {
    [CatalogPageCompanyRole.Developer]: "ic.developer = 1",
    [CatalogPageCompanyRole.Publisher]: "ic.publisher = 1",
    [CatalogPageCompanyRole.Any]: "(ic.developer = 1 OR ic.publisher = 1)",
};

export {
    CatalogPageCompanyRole,
    COMPANY_ROLE_SQL,
    ELIGIBLE_GAME_CATEGORIES,
    ELIGIBLE_GAME_PARAMS,
    ELIGIBLE_GAME_SQL,
    GAME_PAGE_ORDER_SQL,
};
