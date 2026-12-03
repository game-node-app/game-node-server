import { findProfileConnection } from "./find-profile-connection";
import { EConnectionType } from "./connections.constants";

const repository = { findOne: jest.fn() };
const find = (sourceUserId: string) =>
    findProfileConnection(
        repository as any,
        EConnectionType.GOG,
        "profile-1",
        sourceUserId,
    );

beforeEach(() => repository.findOne.mockReset());

it("looks up the profile's own row, never another profile linking the same account", async () => {
    const row = { id: 1, profileUserId: "profile-1", sourceUserId: "acct" };
    repository.findOne.mockResolvedValue(row);
    await expect(find("acct")).resolves.toBe(row);
    expect(repository.findOne).toHaveBeenCalledWith({
        where: { type: EConnectionType.GOG, profileUserId: "profile-1" },
    });
});

it("returns null once the profile's row links another account", async () => {
    repository.findOne.mockResolvedValue({ id: 1, sourceUserId: "other" });
    await expect(find("acct")).resolves.toBeNull();
});

it("returns null when the profile has no connection", async () => {
    repository.findOne.mockResolvedValue(null);
    await expect(find("acct")).resolves.toBeNull();
});
