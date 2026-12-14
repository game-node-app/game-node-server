import { psnPlatformName } from "./psn-platform-name";

test("maps known PSN categories and does not guess the rest", () => {
    expect(psnPlatformName("ps5_native_game")).toBe("PS5");
    expect(psnPlatformName("ps4_game")).toBe("PS4");
    expect(psnPlatformName("pspc_game")).toBe("PC");
    expect(psnPlatformName("ps3_game")).toBeUndefined();
    expect(psnPlatformName("")).toBeUndefined();
});
