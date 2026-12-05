import "reflect-metadata";
import { DataSource } from "typeorm";
import { testEnvironment } from "../../test/igdb/helpers/test-environment";
import { sha256Hex } from "./translation.text";

describe("sha256Hex on the test database", () => {
    let source: DataSource;

    beforeAll(async () => {
        source = await new DataSource({
            ...testEnvironment(process.env).mysql,
            timezone: "Z",
            charset: "utf8mb4",
        }).initialize();
    });

    afterAll(async () => {
        if (source?.isInitialized) {
            await source.destroy();
        }
    });

    it("matches MySQL SHA2(..., 256) for accents and emoji", async () => {
        const text =
            '<p>Olá, coração! 🎮👾 Ação, emoção & café — ação.</p><a href="/jogo?n=1">link</a>';

        const [row] = await source.query("SELECT SHA2(?, 256) AS checksum", [
            text,
        ]);

        expect(sha256Hex(text)).toBe(row.checksum);
    });
});
