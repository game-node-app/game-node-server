/**
 * Remaining Jest compatibility for `bun test`. Bun 1.5 provides hoisted `jest.mock()`,
 * automocking, `mocked`, `requireActual`, `isMockFunction`, `setTimeout` and
 * `advanceTimersByTimeAsync` natively; only `replaceProperty` is still missing.
 */
import { jest } from "bun:test";
// CJS @nestjs/throttler requires ESM-only @nestjs/common; load it once before isolated test globals.
import "@nestjs/throttler";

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

/**
 * `jest.mock("axios")` only intercepts module imports, not `require("axios")` inside
 * CommonJS packages, so replace the real client's request methods in unit tests.
 * Integration runs opt out: they exercise real HTTP.
 */
if (process.env.BUN_TEST_REAL_HTTP !== "1") {
    const axiosModule = require("axios") as Record<string, unknown>;
    const instance = (axiosModule.default ?? axiosModule) as Record<
        string,
        unknown
    >;
    for (const method of [
        "get",
        "post",
        "put",
        "patch",
        "delete",
        "head",
        "options",
        "request",
    ]) {
        instance[method] = jest.fn();
    }
}
