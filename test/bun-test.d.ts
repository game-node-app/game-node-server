/**
 * Minimal typing for the pieces of `bun:test` the Bun preload uses.
 * The specs themselves keep using the jest globals from `@types/jest`.
 */
declare module "bun:test" {
    export const jest: {
        fn: (...args: never[]) => any;
        spyOn: (...args: never[]) => any;
        mock: (...args: never[]) => any;
        clearAllMocks: () => void;
        resetAllMocks: () => void;
        restoreAllMocks: () => void;
        useFakeTimers: (...args: never[]) => void;
        useRealTimers: () => void;
        setSystemTime: (time?: number | Date) => void;
        advanceTimersByTime: (ms: number) => void;
    };
    export function setDefaultTimeout(ms: number): void;
    export function mock(...args: never[]): unknown;
}
