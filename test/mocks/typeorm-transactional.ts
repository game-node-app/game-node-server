/**
 * No-op `typeorm-transactional` for unit tests.
 *
 * This module must be imported *before* anything that decorates a class with
 * `@Transactional`: Bun registers `jest.mock` where it is written (it does not hoist it
 * above imports the way Jest does), and decorators run at class-definition time, so a
 * mock declared in the spec body arrives too late.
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
