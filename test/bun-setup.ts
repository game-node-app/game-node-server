/**
 * Jest compatibility for `bun test`: the specs use the `jest` global, which Bun only
 * exposes as `import { jest } from "bun:test"`. Missing helpers are shimmed here.
 */
import { jest, mock, setDefaultTimeout } from "bun:test";

const compat = jest as unknown as Record<string, unknown>;

compat.setTimeout = (ms: number) => setDefaultTimeout(ms);

// Type-level identity: `jest.mocked(value)` only exists to satisfy the type checker.
compat.mocked = (value: unknown) => value;

// Works for builtins (the usual case); a relative spec inside a mock factory would
// re-enter the mock, so specs that need the real module import it out of band.
compat.requireActual = (spec: string) => require(spec);

compat.isMockFunction = (value: unknown) =>
    typeof value === "function" && "mock" in (value as object);

// Bun advances fake timers synchronously. Async callers schedule timers from promise
// continuations, so advance in small steps and drain microtasks between them.
compat.advanceTimersByTimeAsync = async (ms: number) => {
    const drain = async (count = 20) => {
        for (let i = 0; i < count; i++) await Promise.resolve();
    };
    // Let the promise chain reach its setTimeout call first: timers are scheduled
    // relative to the fake clock, so advancing before it runs would push them past
    // the requested window.
    await drain();
    let remaining = ms;
    while (remaining > 0) {
        const step = Math.min(remaining, 50);
        jest.advanceTimersByTime(step);
        remaining -= step;
        await drain(5);
    }
    await drain();
};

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
 * `jest.mock("x")` without a factory auto-mocks every export in Jest. Bun requires a
 * factory, so build one: a callable mock whose every property is itself a jest.fn().
 */
const moduleMock = compat.mock as (
    spec: string,
    factory?: () => unknown,
) => void;
const autoMock = (shape?: Record<string, unknown>) => {
    const root = jest.fn();
    const proxy: typeof root = new Proxy(root, {
        get(target, property, receiver) {
            // Interop: a default import of the mocked module is the mock itself.
            if (property === "__esModule") return true;
            if (property === "default") return proxy;
            if (typeof property === "symbol" || property in target) {
                return Reflect.get(target, property, receiver);
            }
            const child = jest.fn();
            Object.defineProperty(target, property, {
                value: child,
                configurable: true,
                enumerable: true,
                writable: true,
            });
            return child;
        },
    });
    // Bun builds the module namespace from own properties, so named imports must exist
    // before the module is linked. Functions become mocks; other values stay real.
    for (const [key, value] of Object.entries(shape ?? {})) {
        root[key] = typeof value === "function" ? jest.fn() : value;
    }
    // Bun builds the module namespace from own properties: `default` must exist.
    Object.defineProperty(root, "default", {
        value: proxy,
        enumerable: true,
        configurable: true,
    });
    return proxy;
};
compat.mock = (spec: string, factory?: () => unknown) =>
    moduleMock(spec, factory ?? (() => autoMock()));

(globalThis as unknown as { jest: Record<string, unknown> }).jest = compat;

/**
 * Specs call `jest.mock("axios")` at the top, but Bun cannot hoist it above the hoisted
 * imports, and a CJS default import captures the real module object before the mock is
 * registered. Registering the automock in the preload gives every spec the same mocked
 * axios. Integration runs opt out: they exercise real HTTP.
 */
if (process.env.BUN_TEST_REAL_HTTP !== "1") {
    // Mutate the shared axios object instead of mocking the module: classes, enums and
    // error types stay real, and every importer (including CJS libraries such as the
    // steamapi SDK) sees the same replaced request methods.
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
