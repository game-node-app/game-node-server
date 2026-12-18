/**
 * Remaining Jest compatibility for `bun test`. Bun 1.5 provides hoisted `jest.mock()`,
 * automocking, `mocked`, `requireActual`, `isMockFunction`, `setTimeout` and
 * `advanceTimersByTimeAsync` natively; only `replaceProperty` is still missing.
 */
import { jest } from "bun:test";

const compat = jest as unknown as Record<string, unknown>;

compat.replaceProperty = (object: object, key: PropertyKey, value: unknown) => {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    Object.defineProperty(object, key, {
        value,
        configurable: true,
        writable: true,
        enumerable: descriptor?.enumerable ?? true,
    });
    return {
        restore: () => {
            if (descriptor) Object.defineProperty(object, key, descriptor);
            else delete (object as Record<PropertyKey, unknown>)[key];
        },
    };
};

/**
 * `jest.mock()` is hoisted before imports; the global `jest` object used by the specs
 * is only exposed by `bun:test`.
 */
(globalThis as unknown as { jest: typeof jest }).jest = jest;
