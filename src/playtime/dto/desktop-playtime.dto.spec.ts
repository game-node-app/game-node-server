import "reflect-metadata";
import { plainToInstance } from "class-transformer";
import { validateSync } from "class-validator";
import { SubmitUserPlaytimeDto } from "./create-user-playtime.dto";
import { SubmitDesktopPlaytimeDto } from "./desktop-playtime.dto";

const counter = {
    key: "3f9a",
    gameId: 1,
    platformId: 6,
    totalPlaytimeSeconds: 60,
    firstPlayedDate: "2026-12-01T10:00:00.000Z",
    lastPlayedDate: null,
};
const accepts = (body: object) =>
    validateSync(plainToInstance(SubmitDesktopPlaytimeDto, body)).length === 0;
const withCounter = (change: object) => ({
    deviceId: "pc-000001",
    counters: [{ ...counter, ...change }],
});

describe("SubmitDesktopPlaytimeDto", () => {
    it("accepts counters, also withdrawn ones and ones without dates", () => {
        expect(accepts(withCounter({}))).toBe(true);
        expect(accepts(withCounter({ totalPlaytimeSeconds: 0 }))).toBe(true);
        expect(accepts(withCounter({ firstPlayedDate: undefined }))).toBe(true);
    });

    it.each([
        ["an upper-case key", withCounter({ key: "3F9A" })],
        ["a separator in the key", withCounter({ key: "a:b" })],
        ["a negative total", withCounter({ totalPlaytimeSeconds: -1 })],
        ["a fraction", withCounter({ totalPlaytimeSeconds: 1.5 })],
        ["a huge total", withCounter({ totalPlaytimeSeconds: 2147483648 })],
        ["no game", withCounter({ gameId: undefined })],
        ["a bad date", withCounter({ lastPlayedDate: "yesterday" })],
        ["a short device", { deviceId: "pc", counters: [counter] }],
        ["no counters", { deviceId: "pc-000001", counters: [] }],
        [
            "a key twice",
            { deviceId: "pc-000001", counters: [counter, counter] },
        ],
        [
            "too many counters",
            {
                deviceId: "pc-000001",
                counters: Array.from({ length: 101 }, (_, n) => ({
                    ...counter,
                    key: `k${n}`,
                })),
            },
        ],
        ["a counter that is null", { deviceId: "pc-000001", counters: [null] }],
        [
            "a counter that is an empty array",
            { deviceId: "pc-000001", counters: [[]] },
        ],
        [
            "a counter wrapped in an array",
            { deviceId: "pc-000001", counters: [[counter]] },
        ],
    ])("refuses %s", (_name, body) => {
        expect(accepts(body)).toBe(false);
    });
});

describe("SubmitUserPlaytimeDto", () => {
    it("leaves desktop time to the counters of the devices", () => {
        const errors = (source: string) =>
            validateSync(
                plainToInstance(SubmitUserPlaytimeDto, {
                    gameId: 1,
                    platformId: 6,
                    totalPlaytimeSeconds: 60,
                    source,
                }),
            ).length;
        expect(errors("steam")).toBe(0);
        expect(errors("desktop")).toBeGreaterThan(0);
    });
});
