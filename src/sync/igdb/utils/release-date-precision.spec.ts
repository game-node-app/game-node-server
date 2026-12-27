import { normalizeIgdbGame } from "./game-conversor-utils";
import { resolveReleaseDatePrecision } from "./release-date-precision";

const at = (day: string) => Date.parse(`${day}T00:00:00Z`) / 1000;
const release = (day: string, format: string) => ({
    date: at(day),
    date_format: { id: 1, format },
});

describe("resolveReleaseDatePrecision", () => {
    it.each([
        ["YYYYMMDD", "day"],
        ["YYYYMM", "month"],
        ["YYYYQ1", "quarter"],
        ["YYYYQ2", "quarter"],
        ["YYYYQ3", "quarter"],
        ["YYYYQ4", "quarter"],
        ["YYYY", "year"],
    ])("reads %s as %s", (format, result) => {
        expect(
            resolveReleaseDatePrecision({
                first_release_date: at("2026-12-31"),
                release_dates: [release("2026-12-31", format)],
            }),
        ).toBe(result as never);
    });

    it("uses the most precise release on the first date and ignores other dates", () => {
        const game = {
            first_release_date: at("2026-12-31"),
            release_dates: [
                release("2026-12-31", "YYYY"),
                release("2027-02-10", "YYYYMMDD"),
            ],
        };
        expect(resolveReleaseDatePrecision(game)).toBe("year" as never);
        game.release_dates.push(release("2026-12-31", "YYYYMMDD"));
        expect(resolveReleaseDatePrecision(game)).toBe("day" as never);
    });

    it("is null without a date, so a refresh clears the stored value", () => {
        expect(
            normalizeIgdbGame({
                id: 1,
                release_dates: [{ id: 1, date_format: { format: "TBD" } }],
            }).firstReleaseDatePrecision,
        ).toBeNull();
        expect(
            normalizeIgdbGame({ id: 1 }).firstReleaseDatePrecision,
        ).toBeNull();
    });
});
