import { ValidateBy } from "class-validator";

/**
 * Rejects duplicate entries without class-validator's ArrayUnique: that one compares every pair,
 * even when a size or enum validator already rejected the body, so a large JSON body blocks the
 * event loop. This rejects a too-long array at once, then checks uniqueness with a Set.
 *
 * `identifier` must not throw on elements the other validators reject: `null` and `undefined` fail
 * here, anything else is read like ArrayUnique would read it.
 */
export function IsBoundedArrayUnique<T>(
    max: number,
    identifier: (value: T) => unknown = (value) => value,
) {
    return ValidateBy({
        name: "isBoundedArrayUnique",
        validator: {
            validate: (value: unknown) => {
                // Non-arrays are the IsArray validator's error.
                if (!Array.isArray(value)) return true;
                if (value.length > max) return false;

                const seen = new Set<unknown>();
                for (const item of value as T[]) {
                    if (item === null || item === undefined) return false;
                    const key = identifier(item);
                    if (seen.has(key)) return false;
                    seen.add(key);
                }
                return true;
            },
            defaultMessage: (args) =>
                `All ${args?.property}'s elements must be unique`,
        },
    });
}
