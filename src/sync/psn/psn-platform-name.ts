/** Given a PSN API title category, return the platform name matching the console. */
export function psnPlatformName(category: string): string | undefined {
    switch (category) {
        case "ps5_native_game":
            return "PS5";
        case "ps4_game":
            return "PS4";
        case "pspc_game":
            return "PC";
        default:
            return undefined;
    }
}
