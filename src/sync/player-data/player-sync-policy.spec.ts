import {
    playerBootstrapAt,
    PLAYER_REFRESH_INTERVAL_MS,
    PLAYER_SUPPORTER_REFRESH_INTERVAL_MS,
    playerGameSelection,
    playerRefreshIntervalMs,
} from "./player-sync-policy";

test("supporters refresh hourly while everyone else keeps the daily cadence", () => {
    expect(PLAYER_SUPPORTER_REFRESH_INTERVAL_MS).toBe(3_600_000);
    expect(playerRefreshIntervalMs(true)).toBe(3_600_000);
    expect(playerRefreshIntervalMs(false)).toBe(86_400_000);
});

test("existing accounts span a reproducible 24-hour window across restarts", () => {
    const now = new Date("2026-10-25T10:00:00Z");
    const first = Array.from({ length: 10000 }, (_, i) =>
        playerBootstrapAt(i + 1, `account-${i}`, now).getTime(),
    );
    const repeated = Array.from({ length: 10000 }, (_, i) =>
        playerBootstrapAt(i + 1, `account-${i}`, now).getTime(),
    );
    expect(repeated).toEqual(first);
    const offsets = first.map((value) => value - now.getTime());
    expect(Math.min(...offsets)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...offsets)).toBeLessThan(PLAYER_REFRESH_INTERVAL_MS);
    expect(
        new Set(offsets.map((value) => Math.floor(value / 3600000))).size,
    ).toBe(24);
});

test("an exact bootstrap slot is eligible rather than deferred another day", () => {
    const now = new Date("2026-10-25T00:00:00Z");
    const due = playerBootstrapAt(1, "account", now);
    expect(playerBootstrapAt(1, "account", due)).toEqual(due);
});

test("supporter accounts span a reproducible one-hour window across restarts", () => {
    const now = new Date("2026-10-25T10:00:00Z");
    const interval = playerRefreshIntervalMs(true);
    const first = Array.from({ length: 10000 }, (_, i) =>
        playerBootstrapAt(i + 1, `account-${i}`, now, interval).getTime(),
    );
    const repeated = Array.from({ length: 10000 }, (_, i) =>
        playerBootstrapAt(i + 1, `account-${i}`, now, interval).getTime(),
    );
    expect(repeated).toEqual(first);
    const offsets = first.map((value) => value - now.getTime());
    expect(Math.min(...offsets)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...offsets)).toBeLessThan(interval);
    expect(Math.max(...offsets)).toBeLessThan(
        PLAYER_SUPPORTER_REFRESH_INTERVAL_MS,
    );
});

test("an exact supporter bootstrap slot is eligible rather than deferred another hour", () => {
    const now = new Date("2026-10-25T00:00:00Z");
    const interval = playerRefreshIntervalMs(true);
    const due = playerBootstrapAt(1, "account", now, interval);
    expect(playerBootstrapAt(1, "account", due, interval)).toEqual(due);
});

describe("achievement refresh selection", () => {
    const now = new Date("2026-10-25T00:00:00Z");
    const recentlyChecked = {
        checkedAt: new Date(now.getTime() - 2 * 86400000),
        outcome: "complete",
        activityFingerprint: "unchanged",
        nextEligibleAt: now,
        reconcileAt: new Date(now.getTime() + 5 * 86400000),
        retryAt: null,
        leaseExpiresAt: null,
    } as any;

    it("selects initial, changed, failed, and due reconciliation work", () => {
        expect(playerGameSelection(undefined, "first", now)).toBe("initial");
        expect(playerGameSelection(recentlyChecked, "changed", now)).toBe(
            "activity",
        );
        expect(
            playerGameSelection(
                { ...recentlyChecked, outcome: "failed", retryAt: now } as any,
                "unchanged",
                now,
            ),
        ).toBe("retry");
        expect(
            playerGameSelection(
                { ...recentlyChecked, reconcileAt: now } as any,
                "unchanged",
                now,
            ),
        ).toBe("reconciliation");
    });

    it("skips an unchanged recently checked game", () => {
        expect(
            playerGameSelection(recentlyChecked, "unchanged", now),
        ).toBeUndefined();
    });

    it("keeps successful empty or unsupported results out of daily retries", () => {
        for (const outcome of ["empty", "unsupported"]) {
            expect(
                playerGameSelection(
                    { ...recentlyChecked, outcome } as any,
                    "unchanged",
                    now,
                ),
            ).toBeUndefined();
        }
    });

    it("uses changed mapping or catalogue fingerprints and due retries", () => {
        expect(
            playerGameSelection(recentlyChecked, "new-mapping-version", now),
        ).toBe("activity");
        expect(
            playerGameSelection(
                {
                    ...recentlyChecked,
                    outcome: "incomplete",
                    retryAt: new Date(now.getTime() + 60_000),
                } as any,
                "unchanged",
                now,
            ),
        ).toBeUndefined();
        expect(
            playerGameSelection(
                {
                    ...recentlyChecked,
                    outcome: "incomplete",
                    retryAt: now,
                } as any,
                "unchanged",
                now,
            ),
        ).toBe("retry");
    });
});
