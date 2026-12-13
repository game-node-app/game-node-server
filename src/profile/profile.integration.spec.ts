import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { DataSource } from "typeorm";
import { testEnvironment } from "../../test/igdb/helpers/test-environment";
import { LevelService } from "../level/level.service";
import { UserLevel } from "../level/entities/user-level.entity";
import { UserInitService } from "../user/user-init/user-init.service";
import { ProfileService } from "./profile.service";
import { ProfileSlugBackfillService } from "./profile-slug-backfill.service";
import { Profile } from "./entities/profile.entity";
import { ProfileVideo } from "./entities/profile-video.entity";

const ADMIN = { username: "root", password: "igdb-test-root" };

/**
 * Profile creation and slug catch-up on real MySQL: the transaction and the duplicate handling
 * depend on the dialect, so a mocked repository cannot prove them.
 */
describe("profile onboarding atomicity and slug catch-up (integration)", () => {
    let admin: DataSource;
    let source: DataSource;
    let profileService: ProfileService;
    let backfillService: ProfileSlugBackfillService;
    const database = `profile_test_${randomUUID().replaceAll("-", "")}`;

    // Ordering by userId is part of the catch-up, so fixtures choose their own sortable ids.
    let sequence = 0;
    const orderedUserId = () => (++sequence).toString().padStart(36, "0");

    const insertProfile = async (
        userId: string,
        username: string,
        slug: string | null,
    ) =>
        await source.query(
            `INSERT INTO \`profile\` (\`userId\`, \`username\`, \`slug\`, \`createdAt\`, \`updatedAt\`)
             VALUES (?, ?, ?, '2026-01-01 00:00:00.000000', '2026-01-01 00:00:00.000000')`,
            [userId, username, slug],
        );

    const profileRow = async (userId: string) =>
        (
            await source.query(
                `SELECT \`slug\`, \`username\`,
                     DATE_FORMAT(\`updatedAt\`, '%Y-%m-%d %H:%i:%s.%f') AS updatedAt
                 FROM \`profile\` WHERE \`userId\` = ?`,
                [userId],
            )
        )[0];

    const countProfile = async (userId: string) =>
        Number(
            (
                await source.query(
                    "SELECT COUNT(*) AS total FROM `profile` WHERE `userId` = ?",
                    [userId],
                )
            )[0].total,
        );

    const countOnboarding = async (userId: string) =>
        Number(
            (
                await source.query(
                    "SELECT COUNT(*) AS total FROM `user_onboarding` WHERE `profileUserId` = ?",
                    [userId],
                )
            )[0].total,
        );

    const countLevel = async (userId: string) =>
        Number(
            (
                await source.query(
                    "SELECT COUNT(*) AS total FROM `user_level` WHERE `userId` = ?",
                    [userId],
                )
            )[0].total,
        );

    beforeAll(async () => {
        const mysql = testEnvironment(process.env).mysql;
        admin = await new DataSource({
            type: "mysql",
            host: mysql.host,
            port: mysql.port,
            ...ADMIN,
        }).initialize();
        await admin.query(`CREATE DATABASE \`${database}\``);

        source = await new DataSource({
            type: "mysql",
            host: mysql.host,
            port: mysql.port,
            ...ADMIN,
            database,
            timezone: "Z",
            entities: [resolve(__dirname, "..", "**/*.entity.ts")],
        }).initialize();
        // shortcut: these credential tables' decorators do not match their migrations,
        // remove once they do (same exemption as test/notifications/notification-test-harness).
        source.getMetadata("UserConnectionCredential").synchronize = false;
        source.getMetadata("PsnSystemCredential").synchronize = false;
        await source.synchronize();

        profileService = new ProfileService(
            source.getRepository(Profile),
            source.getRepository(ProfileVideo),
            {} as never,
            {} as never,
            { enqueue: jest.fn() } as never,
        );
        backfillService = new ProfileSlugBackfillService(source);
    }, 120000);

    afterAll(async () => {
        if (source?.isInitialized) await source.destroy();
        if (admin?.isInitialized) {
            await admin.query(`DROP DATABASE IF EXISTS \`${database}\``);
            await admin.destroy();
        }
    });

    it("has the onboarding entity registered for ProfileService's transaction", () => {
        expect(source.hasMetadata("UserOnboarding")).toBe(true);
    });

    it("stores an address longer than the 20-character username", async () => {
        const userId = randomUUID();
        const slug = "ffi".repeat(20);

        await insertProfile(userId, "ﬃ".repeat(20), slug);

        expect(await profileRow(userId)).toMatchObject({ slug });
    });

    it("keeps the onboarding row when level creation fails after the profile exists", async () => {
        const userId = randomUUID();
        const levelService = new LevelService(source.getRepository(UserLevel));
        const findOneOrCreate = jest
            .spyOn(levelService, "findOneOrCreateByUserId")
            .mockRejectedValueOnce(new Error("injected level failure"));
        const createProfile = jest.spyOn(profileService, "create");
        const userInit = new UserInitService(
            { findOneById: async () => ({}), create: async () => {} } as never,
            profileService,
            levelService,
        );

        await userInit.init(userId);

        // The retried init sees the profile, but onboarding was committed with it.
        expect(createProfile).toHaveBeenCalledTimes(1);
        expect(findOneOrCreate).toHaveBeenCalledTimes(2);
        expect(await countProfile(userId)).toBe(1);
        expect(await countOnboarding(userId)).toBe(1);
        expect(await countLevel(userId)).toBe(1);
    }, 60000);

    it("keeps no profile when the onboarding insert fails", async () => {
        const userId = randomUUID();
        await source.query(
            "RENAME TABLE `user_onboarding` TO `user_onboarding_off`",
        );
        try {
            await expect(profileService.create(userId)).rejects.toThrow();
            expect(await countProfile(userId)).toBe(0);
        } finally {
            await source.query(
                "RENAME TABLE `user_onboarding_off` TO `user_onboarding`",
            );
        }
    });

    it("fills addresses created after the migration backfill, once", async () => {
        const owner = orderedUserId();
        const reusing = orderedUserId();
        const secondReusing = orderedUserId();
        const reserved = orderedUserId();
        const nonLatin = orderedUserId();
        await insertProfile(owner, "player-one", "player-one");
        await insertProfile(reusing, "player.one", null);
        await insertProfile(secondReusing, "player one", null);
        await insertProfile(reserved, "Admin!", null);
        await insertProfile(nonLatin, "日本語テスト", null);

        await expect(backfillService.fillMissingSlugs()).resolves.toBe(2);

        expect(await profileRow(reusing)).toEqual({
            slug: "player-one-2",
            username: "player.one",
            updatedAt: "2026-01-01 00:00:00.000000",
        });
        expect(await profileRow(secondReusing)).toEqual({
            slug: "player-one-3",
            username: "player one",
            updatedAt: "2026-01-01 00:00:00.000000",
        });
        expect(await profileRow(owner)).toMatchObject({ slug: "player-one" });
        expect(await profileRow(reserved)).toMatchObject({ slug: null });
        expect(await profileRow(nonLatin)).toMatchObject({ slug: null });

        // Idempotent: a second pass writes nothing.
        await expect(backfillService.fillMissingSlugs()).resolves.toBe(0);
        expect(await profileRow(reusing)).toMatchObject({
            slug: "player-one-2",
        });
    });

    it("stays conflict-safe when two replicas run it at once", async () => {
        const owner = orderedUserId();
        const first = orderedUserId();
        const second = orderedUserId();
        await insertProfile(owner, "parallel-name", "parallel-name");
        await insertProfile(first, "parallel.name", null);
        await insertProfile(second, "parallel name", null);

        const filled = await Promise.all([
            backfillService.fillMissingSlugs(),
            backfillService.fillMissingSlugs(),
        ]);

        expect(filled[0] + filled[1]).toBe(2);
        const slugs = [
            (await profileRow(first)).slug,
            (await profileRow(second)).slug,
        ].sort();
        expect(slugs).toEqual(["parallel-name-2", "parallel-name-3"]);
    });
});
