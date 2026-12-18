/**
 * No-op `typeorm-transactional` for unit tests.
 *
 * Imported before modules that decorate classes with `@Transactional`, so the
 * decorator is replaced before class-definition time.
 */
const callbacks: Array<() => void> = [];

jest.mock("typeorm-transactional", () => ({
    Transactional:
        () =>
        (_target: object, _name: string, descriptor: PropertyDescriptor) =>
            descriptor,
    runOnTransactionCommit: (callback: () => void) => {
        callbacks.push(callback);
    },
}));

/** Commit hooks collected by the mocked decorator, for tests that assert on them. */
export const transactionCommitCallbacks = callbacks;
