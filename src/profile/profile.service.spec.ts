jest.mock("../statistics/statistics-target.repository", () => ({
    cleanupStatisticsProfile: jest.fn(async () => undefined),
}));
jest.mock("unique-username-generator", () => ({
    generateUsername: jest.fn(),
}));

import { ValidationPipe } from "@nestjs/common";
import { getMetadataArgsStorage, In, Not, QueryFailedError } from "typeorm";
import { generateUsername } from "unique-username-generator";
import { ProfileService } from "./profile.service";
import { Profile } from "./entities/profile.entity";
import { ProfileAvatar } from "./entities/profile-avatar.entity";
import { ProfileBanner } from "./entities/profile-banner.entity";
import { ProfileVideo } from "./entities/profile-video.entity";
import { UserOnboarding } from "../onboarding/entities/user-onboarding.entity";
import { UpdateProfileImageDto } from "./dto/update-profile-image.dto";
import { UpdateProfileDto } from "./dto/update-profile.dto";
import { CustomCoverMode } from "../game/game-cover/game-cover.constants";
import { LibraryVisibility } from "../libraries/library-visibility.constants";
import { lockoutAuthService } from "../../test/mocks/lockout-auth-service.mock";
import { ContentTranslationSourceType } from "../translation/translation.registry";
import type { ArgumentMetadata } from "@nestjs/common";

function imageFile(): Express.Multer.File {
    return {
        encoding: "7bit",
        mimetype: "image/png",
        size: 12,
        buffer: Buffer.from("image"),
    } as Express.Multer.File;
}

function updateFixture() {
    const events: string[] = [];
    const previousAvatar = {
        id: 3,
        filename: "old-avatar",
        extension: "png",
    };
    const videoRow = {
        id: 9,
        filename: "old-video",
        type: "avatar",
        status: "processing",
    };
    const avatars = {
        create: jest.fn((details) => ({ id: 4, ...details })),
        save: jest.fn(async (image) => {
            events.push("save-image");
            return image;
        }),
        delete: jest.fn(async () => {
            events.push("delete-old-image-row");
        }),
    };
    const banners = {
        create: jest.fn((details) => ({ id: 5, ...details })),
        save: jest.fn(async (image) => image),
        delete: jest.fn(async () => undefined),
    };
    const videos = {
        findOne: jest.fn(async () => {
            events.push("lock-video");
            return videoRow;
        }),
        delete: jest.fn(async () => {
            events.push("delete-video-row");
        }),
    };
    const profiles = {
        findOne: jest.fn(async () => {
            events.push("read-images");
            return { userId: "user-1", avatar: previousAvatar, banner: null };
        }),
        save: jest.fn(async (profile) => {
            events.push("save-profile");
            return profile;
        }),
    };
    const manager = {
        getRepository: jest.fn((entity: unknown) => {
            if (entity === ProfileVideo) return videos;
            if (entity === Profile) return profiles;
            if (entity === ProfileAvatar) return avatars;
            if (entity === ProfileBanner) return banners;
            throw new Error("Unexpected repository");
        }),
    };
    const profileRepository = {
        findOne: jest.fn(async () => ({ userId: "user-1" })),
        manager: {
            transaction: jest.fn(async (callback: (m: unknown) => unknown) => {
                events.push("begin");
                const result = await callback(manager);
                events.push("commit");
                return result;
            }),
        },
    };
    const upload = {
        save: jest.fn(
            async (): Promise<{
                fileName: string;
                fileExt: string;
                contentType?: string;
            }> => ({
                fileName: "new-avatar",
                fileExt: "png",
                contentType: "image/png",
            }),
        ),
        delete: jest.fn(async (key: string) => {
            events.push(`delete-object:${key}`);
        }),
    };
    const service = new ProfileService(
        profileRepository as never,
        {} as never,
        {} as never,
        upload as never,
        { enqueue: jest.fn() } as never,
    );

    return {
        service,
        events,
        avatars,
        banners,
        videos,
        profiles,
        profileRepository,
        upload,
        previousAvatar,
        videoRow,
    };
}

function deletionFixture() {
    const events: string[] = [];
    const transactionProfileRepository = {
        findOne: jest.fn(async () => {
            events.push("lock-profile");
            return { userId: "user-1" };
        }),
        delete: jest.fn(async () => {
            events.push("delete-profile");
        }),
    };
    const manager = {
        getRepository: jest.fn(() => transactionProfileRepository),
    };
    const profileRepository = {
        findOne: jest.fn(async () => {
            events.push("read-media");
            return {
                userId: "user-1",
                avatar: { filename: "old-avatar", extension: "png" },
                banner: { filename: "old-banner", extension: "jpeg" },
            };
        }),
        manager: {
            transaction: jest.fn(async (callback: (m: unknown) => unknown) => {
                events.push("begin");
                await callback(manager);
                events.push("commit");
            }),
        },
    };
    const profileVideoRepository = {
        find: jest.fn(async () => {
            events.push("read-videos");
            return [{ filename: "old-video" }, { filename: null }];
        }),
    };
    const notifications = {
        invalidateProfile: jest.fn(async () => {
            events.push("invalidate");
        }),
    };
    const upload = {
        delete: jest.fn(async (key: string) => {
            events.push(`delete-object:${key}`);
        }),
    };
    const service = new ProfileService(
        profileRepository as never,
        profileVideoRepository as never,
        {} as never,
        upload as never,
        { enqueue: jest.fn() } as never,
        notifications as never,
    );

    return { service, events, profileRepository, upload };
}

describe("ProfileService", () => {
    it("reports isSuspended for an active expiring lockout and isBanned for a permanent one", async () => {
        const day = 24 * 60 * 60 * 1000;
        const ids = ["active", "suspended", "expired", "banned", "no-user"];
        const service = new ProfileService(
            { find: async () => ids.map((userId) => ({ userId })) } as any,
            {} as any,
            lockoutAuthService([
                { id: "active", banned: false },
                {
                    id: "suspended",
                    banned: true,
                    banExpires: new Date(Date.now() + day),
                },
                {
                    id: "expired",
                    banned: true,
                    banExpires: new Date(Date.now() - day),
                },
                { id: "banned", banned: true, banExpires: null },
            ]),
            {} as any,
            { enqueue: jest.fn() } as any,
        );

        const result = await service.findAll();

        expect(
            Object.fromEntries(
                result.map(({ profile, isSuspended, isBanned }) => [
                    profile.userId,
                    { isSuspended, isBanned },
                ]),
            ),
        ).toEqual({
            active: { isSuspended: false, isBanned: false },
            suspended: { isSuspended: true, isBanned: false },
            expired: { isSuspended: false, isBanned: false },
            banned: { isSuspended: false, isBanned: true },
            "no-user": { isSuspended: false, isBanned: false },
        });
    });

    describe("updateProfileImage", () => {
        const dto = { type: "avatar" } as UpdateProfileImageDto;

        it("keeps the old image and video when storing the new file fails", async () => {
            const fixture = updateFixture();
            fixture.upload.save.mockRejectedValue(new Error("S3 down"));

            await expect(
                fixture.service.updateProfileImage("user-1", dto, imageFile()),
            ).rejects.toMatchObject({ status: 500 });

            expect(
                fixture.profileRepository.manager.transaction,
            ).not.toHaveBeenCalled();
            expect(fixture.avatars.delete).not.toHaveBeenCalled();
            expect(fixture.videos.delete).not.toHaveBeenCalled();
            expect(fixture.upload.delete).not.toHaveBeenCalled();
        });

        it("locks the video row before reading images and deletes objects after commit", async () => {
            const fixture = updateFixture();

            await fixture.service.updateProfileImage(
                "user-1",
                dto,
                imageFile(),
            );

            expect(fixture.videos.findOne).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { profileUserId: "user-1", type: "avatar" },
                    lock: { mode: "pessimistic_write" },
                }),
            );
            expect(fixture.videos.delete).toHaveBeenCalledWith(
                fixture.videoRow.id,
            );
            expect(fixture.events).toEqual([
                "begin",
                "lock-video",
                "read-images",
                "save-image",
                "save-profile",
                "delete-old-image-row",
                "delete-video-row",
                "commit",
                "delete-object:old-avatar.png",
                "delete-object:old-video.mp4",
            ]);
        });

        it("deletes the poster the worker published first as the old image", async () => {
            const fixture = updateFixture();
            fixture.profiles.findOne.mockResolvedValue({
                userId: "user-1",
                avatar: {
                    id: 11,
                    filename: "worker-poster",
                    extension: "jpeg",
                },
                banner: null,
            });

            await fixture.service.updateProfileImage(
                "user-1",
                dto,
                imageFile(),
            );

            expect(fixture.avatars.delete).toHaveBeenCalledWith(11);
            expect(fixture.upload.delete.mock.calls).toEqual([
                ["worker-poster.jpeg"],
                ["old-video.mp4"],
            ]);
        });

        it("replaces a published banner video when saving a static banner", async () => {
            const fixture = updateFixture();
            const previousBanner = {
                id: 6,
                filename: "old-banner",
                extension: "png",
            };
            fixture.profiles.findOne.mockResolvedValue({
                userId: "user-1",
                avatar: null,
                banner: previousBanner,
            } as never);
            fixture.videos.findOne.mockResolvedValue({
                ...fixture.videoRow,
                type: "banner",
            });
            fixture.upload.save.mockResolvedValue({
                fileName: "new-banner",
                fileExt: "png",
            });

            await fixture.service.updateProfileImage(
                "user-1",
                { type: "banner" } as UpdateProfileImageDto,
                imageFile(),
            );

            expect(fixture.videos.findOne).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { profileUserId: "user-1", type: "banner" },
                }),
            );
            expect(fixture.banners.delete).toHaveBeenCalledWith(
                previousBanner.id,
            );
            expect(fixture.videos.delete).toHaveBeenCalledWith(
                fixture.videoRow.id,
            );
            expect(fixture.profiles.save).toHaveBeenCalledWith(
                expect.objectContaining({
                    banner: expect.objectContaining({ id: 5 }),
                }),
            );
            expect(fixture.avatars.save).not.toHaveBeenCalled();
            expect(fixture.upload.delete.mock.calls).toEqual([
                ["old-banner.png"],
                ["old-video.mp4"],
            ]);
        });

        it("does not fail the request when object deletion fails", async () => {
            const fixture = updateFixture();
            fixture.upload.delete.mockImplementation(async (key: string) => {
                if (key === "old-avatar.png") throw new Error("S3 down");
            });

            await expect(
                fixture.service.updateProfileImage("user-1", dto, imageFile()),
            ).resolves.toBeUndefined();

            expect(fixture.upload.delete.mock.calls).toEqual([
                ["old-avatar.png"],
                ["old-video.mp4"],
            ]);
        });

        it("persists the verified contentType returned by UploadService instead of the client MIME type", async () => {
            const fixture = updateFixture();
            fixture.upload.save.mockResolvedValue({
                fileName: "new-avatar",
                fileExt: "png",
                contentType: "image/png",
            });

            await fixture.service.updateProfileImage("user-1", dto, {
                ...imageFile(),
                mimetype: "text/html",
            });

            expect(fixture.avatars.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    filename: "new-avatar",
                    extension: "png",
                    mimetype: "image/png",
                }),
            );
        });
    });

    describe("findOneById", () => {
        it("returns a stored GIF avatar unchanged", async () => {
            const fixture = updateFixture();
            const gifAvatar = {
                id: 1,
                filename: "legacy-avatar",
                extension: "gif",
                mimetype: "image/gif",
            };
            const profile = {
                userId: "user-1",
                avatar: gifAvatar,
                banner: null,
            };
            fixture.profileRepository.findOne.mockResolvedValue(profile);

            await expect(fixture.service.findOneById("user-1")).resolves.toBe(
                profile,
            );
            expect(fixture.profileRepository.findOne).toHaveBeenCalledWith({
                where: { userId: "user-1" },
                relations: { avatar: true, banner: true },
            });
        });
    });

    describe("findManyByIds", () => {
        it("loads profiles with avatar and banner in one query", async () => {
            const profiles = [{ userId: "user-1" }, { userId: "user-2" }];
            const find = jest.fn(async () => profiles);
            const service = new ProfileService(
                { find } as never,
                {} as never,
                {} as never,
                {} as never,
                { enqueue: jest.fn() } as never,
            );

            await expect(
                service.findManyByIds(["user-1", "user-2"]),
            ).resolves.toBe(profiles);
            expect(find).toHaveBeenCalledWith({
                where: { userId: In(["user-1", "user-2"]) },
                relations: { avatar: true, banner: true },
            });
        });

        it("returns no rows without querying for an empty batch", async () => {
            const find = jest.fn();
            const service = new ProfileService(
                { find } as never,
                {} as never,
                {} as never,
                {} as never,
                { enqueue: jest.fn() } as never,
            );

            await expect(service.findManyByIds([])).resolves.toEqual([]);
            expect(find).not.toHaveBeenCalled();
        });
    });

    describe("findRolesByUserIds", () => {
        it("delegates to AuthService.getUserRolesMany", async () => {
            const roles = new Map([["user-1", ["user", "mod"]]]);
            const getUserRolesMany = jest.fn(async () => roles);
            const service = new ProfileService(
                {} as never,
                {} as never,
                { getUserRolesMany } as never,
                {} as never,
                { enqueue: jest.fn() } as never,
            );

            await expect(
                service.findRolesByUserIds(["user-1", "user-2"]),
            ).resolves.toBe(roles);
            expect(getUserRolesMany).toHaveBeenCalledWith(["user-1", "user-2"]);
        });
    });

    describe("slug storage", () => {
        it("is wide enough for the NFKD expansion and backfill suffix of a username", () => {
            const column = getMetadataArgsStorage().columns.find(
                (column) =>
                    column.target === Profile && column.propertyName === "slug",
            );

            expect(column?.options.length).toBe(255);
        });
    });

    describe("deleteByUserId", () => {
        it("deletes avatar, banner and video objects only after commit", async () => {
            const fixture = deletionFixture();

            await fixture.service.deleteByUserId("user-1");

            expect(fixture.events).toEqual([
                "read-media",
                "read-videos",
                "begin",
                "lock-profile",
                "invalidate",
                "delete-profile",
                "commit",
                "delete-object:old-avatar.png",
                "delete-object:old-banner.jpeg",
                "delete-object:old-video.mp4",
            ]);
        });

        it("does not fail when an object deletion fails", async () => {
            const fixture = deletionFixture();
            fixture.upload.delete.mockRejectedValue(new Error("S3 down"));

            await expect(
                fixture.service.deleteByUserId("user-1"),
            ).resolves.toBeUndefined();
        });
    });

    describe("customCoverMode", () => {
        it("defaults to any", () => {
            const column = getMetadataArgsStorage().columns.find(
                (column) =>
                    column.target === Profile &&
                    column.propertyName === "customCoverMode",
            );

            expect(column?.options.default).toBe(CustomCoverMode.Any);
        });

        it("stores a valid mode and leaves other fields unchanged", async () => {
            const profile = {
                userId: "user-1",
                username: "me",
                bio: "old bio",
                customCoverMode: CustomCoverMode.Any,
            };
            const profileRepository = {
                findOne: jest.fn(async () => ({ ...profile })),
                save: jest.fn(async (value) => value),
            };
            const service = new ProfileService(
                profileRepository as never,
                {} as never,
                {} as never,
                {} as never,
                { enqueue: jest.fn() } as never,
            );

            await service.update("user-1", {
                customCoverMode: CustomCoverMode.PreferYours,
            });

            expect(profileRepository.save).toHaveBeenCalledWith({
                ...profile,
                customCoverMode: CustomCoverMode.PreferYours,
            });
        });

        it("rejects an invalid mode with 400 and accepts a valid one", async () => {
            const pipe = new ValidationPipe({ transform: true });
            const metadata: ArgumentMetadata = {
                type: "body",
                metatype: UpdateProfileDto,
            };

            await expect(
                pipe.transform({ customCoverMode: "sometimes" }, metadata),
            ).rejects.toMatchObject({ status: 400 });
            await expect(
                pipe.transform(
                    { customCoverMode: CustomCoverMode.None },
                    metadata,
                ),
            ).resolves.toMatchObject({
                customCoverMode: CustomCoverMode.None,
            });
        });
    });

    describe("bio translation", () => {
        it("enqueues the bio after saving it", async () => {
            const profile = {
                userId: "user-1",
                username: "me",
                bio: "old bio",
            };
            const profileRepository = {
                findOne: jest.fn(async () => ({ ...profile })),
                save: jest.fn(async (value) => value),
            };
            const contentTranslation = {
                enqueue: jest.fn(async () => undefined),
            };
            const service = new ProfileService(
                profileRepository as never,
                {} as never,
                {} as never,
                {} as never,
                contentTranslation as never,
            );

            await service.update("user-1", { bio: "new bio" });

            expect(contentTranslation.enqueue).toHaveBeenCalledWith(
                ContentTranslationSourceType.PROFILE_BIO,
                "user-1",
            );
        });
    });

    describe("libraryVisibility", () => {
        function fixtureFor(profile: Record<string, unknown>) {
            const profileRepository = {
                findOne: jest.fn(async () => ({ ...profile })),
                save: jest.fn(async (value) => value),
            };
            const notifications = {
                invalidateLibraryContent: jest.fn(async () => undefined),
            };
            const service = new ProfileService(
                profileRepository as never,
                {} as never,
                {} as never,
                {} as never,
                { enqueue: jest.fn() } as never,
                notifications as never,
            );

            return { service, profileRepository, notifications };
        }

        it("defaults to public", () => {
            const column = getMetadataArgsStorage().columns.find(
                (column) =>
                    column.target === Profile &&
                    column.propertyName === "libraryVisibility",
            );

            expect(column?.options.default).toBe(LibraryVisibility.Public);
        });

        it("stores a valid level, keeps other fields and invalidates notifications", async () => {
            const profile = {
                userId: "user-1",
                username: "me",
                bio: "old bio",
                customCoverMode: CustomCoverMode.Any,
                libraryVisibility: LibraryVisibility.Public,
            };
            const { service, profileRepository, notifications } =
                fixtureFor(profile);

            await service.update("user-1", {
                libraryVisibility: LibraryVisibility.Followers,
            });

            expect(profileRepository.save).toHaveBeenCalledWith({
                ...profile,
                libraryVisibility: LibraryVisibility.Followers,
            });
            expect(notifications.invalidateLibraryContent).toHaveBeenCalledWith(
                "user-1",
            );
        });

        it("rejects an invalid level with 400 and accepts a valid one", async () => {
            const pipe = new ValidationPipe({ transform: true });
            const metadata: ArgumentMetadata = {
                type: "body",
                metatype: UpdateProfileDto,
            };

            await expect(
                pipe.transform({ libraryVisibility: "friends" }, metadata),
            ).rejects.toMatchObject({ status: 400 });
            await expect(
                pipe.transform(
                    { libraryVisibility: LibraryVisibility.Private },
                    metadata,
                ),
            ).resolves.toMatchObject({
                libraryVisibility: LibraryVisibility.Private,
            });
        });

        it.each([
            [
                "public to followers",
                LibraryVisibility.Public,
                LibraryVisibility.Followers,
                1,
            ],
            [
                "followers to private",
                LibraryVisibility.Followers,
                LibraryVisibility.Private,
                1,
            ],
            [
                "public to private",
                LibraryVisibility.Public,
                LibraryVisibility.Private,
                1,
            ],
            [
                "private to followers",
                LibraryVisibility.Private,
                LibraryVisibility.Followers,
                0,
            ],
            [
                "followers to followers",
                LibraryVisibility.Followers,
                LibraryVisibility.Followers,
                0,
            ],
            [
                "followers with the level omitted",
                LibraryVisibility.Followers,
                undefined,
                0,
            ],
        ])(
            "invalidates notifications only when the level becomes stricter: %s",
            async (_case, stored, requested, expectedCalls) => {
                const { service, notifications } = fixtureFor({
                    userId: "user-1",
                    libraryVisibility: stored,
                });

                await service.update("user-1", {
                    libraryVisibility: requested,
                });

                expect(
                    notifications.invalidateLibraryContent,
                ).toHaveBeenCalledTimes(expectedCalls);
            },
        );
    });

    describe("username and slug", () => {
        const DAY = 24 * 60 * 60 * 1000;

        function fixtureFor(
            profile: Record<string, unknown>,
            options: { saveError?: Error; exists?: jest.Mock } = {},
        ) {
            const stored: Record<string, unknown> = {
                libraryVisibility: LibraryVisibility.Public,
                customCoverMode: CustomCoverMode.Any,
                bio: null,
                usernameLastUpdatedAt: null,
                createdAt: new Date(Date.now() - 365 * DAY),
                ...profile,
            };
            const profileRepository = {
                findOne: jest.fn(async () => stored),
                save: jest.fn(async (value) => {
                    if (options.saveError) throw options.saveError;
                    return value;
                }),
                exists: options.exists ?? jest.fn(async () => false),
            };
            const service = new ProfileService(
                profileRepository as never,
                {} as never,
                {} as never,
                {} as never,
                { enqueue: jest.fn() } as never,
            );

            return { service, profileRepository, stored };
        }

        it("derives the address when the username changes", async () => {
            const { service, profileRepository } = fixtureFor({
                userId: "user-1",
                username: "old",
                slug: "old",
            });

            await service.update("user-1", { username: "Cássio Silva" });

            expect(profileRepository.save).toHaveBeenCalledWith(
                expect.objectContaining({
                    username: "Cássio Silva",
                    slug: "cassio-silva",
                }),
            );
        });

        describe("create", () => {
            const mockedGenerateUsername = jest.mocked(generateUsername);

            beforeEach(() => {
                mockedGenerateUsername.mockReset();
                mockedGenerateUsername.mockReturnValue("placeholder-user");
            });

            function duplicateKey() {
                return new QueryFailedError("INSERT INTO `profile`", [], {
                    code: "ER_DUP_ENTRY",
                } as never);
            }

            function createFixture(
                options: {
                    taken?: (where: Record<string, unknown>) => boolean;
                    insertErrors?: Error[];
                    ownProfileExists?: boolean;
                } = {},
            ) {
                const events: string[] = [];
                const usernames: string[] = [];
                const insert = jest.fn(async (profile: Profile) => {
                    events.push("insert-profile");
                    usernames.push(profile.username);
                    const error = options.insertErrors?.shift();
                    if (error) throw error;
                });
                const values = jest.fn(() => builder);
                const builder: any = {
                    insert: () => builder,
                    into: () => builder,
                    values,
                    orIgnore: () => builder,
                    execute: async () => {
                        events.push("insert-onboarding");
                    },
                };
                const manager = {
                    getRepository: jest.fn((entity: unknown) => {
                        if (entity === Profile) return { insert };
                        if (entity === UserOnboarding) {
                            return { createQueryBuilder: () => builder };
                        }
                        throw new Error("Unexpected repository");
                    }),
                };
                const profileRepository = {
                    exists: jest.fn(
                        async ({
                            where,
                        }: {
                            where: Record<string, unknown>;
                        }) => {
                            if ("userId" in where) {
                                return options.ownProfileExists ?? false;
                            }
                            return options.taken?.(where) ?? false;
                        },
                    ),
                    manager: {
                        transaction: jest.fn(
                            async (callback: (m: unknown) => unknown) => {
                                events.push("begin");
                                const result = await callback(manager);
                                events.push("commit");
                                return result;
                            },
                        ),
                    },
                };
                const service = new ProfileService(
                    profileRepository as never,
                    {} as never,
                    {} as never,
                    {} as never,
                    { enqueue: jest.fn() } as never,
                );

                return {
                    service,
                    profileRepository,
                    insert,
                    values,
                    events,
                    usernames,
                };
            }

            it("writes the profile and its onboarding row in one transaction", async () => {
                const { service, insert, values, events } = createFixture();

                await service.create("user-1");

                expect(insert).toHaveBeenCalledWith({
                    userId: "user-1",
                    username: "placeholder-user",
                    slug: "placeholder-user",
                });
                expect(values).toHaveBeenCalledWith({
                    profileUserId: "user-1",
                    focusModes: [],
                });
                expect(events).toEqual([
                    "begin",
                    "insert-profile",
                    "insert-onboarding",
                    "commit",
                ]);
            });

            it("picks another candidate when the address belongs to another profile", async () => {
                mockedGenerateUsername
                    .mockReturnValueOnce("player-one")
                    .mockReturnValueOnce("player-two");
                const { service, insert } = createFixture({
                    taken: (where) => where.slug === "player-one",
                });

                await service.create("user-1");

                expect(insert).toHaveBeenCalledWith(
                    expect.objectContaining({ username: "player-two" }),
                );
            });

            it("does not use a generated username whose address is reserved", async () => {
                mockedGenerateUsername
                    .mockReturnValueOnce("admin")
                    .mockReturnValueOnce("cassio");
                const { service, insert } = createFixture();

                await service.create("user-1");

                expect(insert).toHaveBeenCalledWith(
                    expect.objectContaining({
                        username: "cassio",
                        slug: "cassio",
                    }),
                );
            });

            it("retries a new candidate when the unique key was taken between the checks", async () => {
                mockedGenerateUsername
                    .mockReturnValueOnce("first-name")
                    .mockReturnValueOnce("second-name");
                const { service, insert, usernames } = createFixture({
                    insertErrors: [duplicateKey()],
                });

                await service.create("user-1");

                expect(insert).toHaveBeenCalledTimes(2);
                expect(usernames).toEqual(["first-name", "second-name"]);
            });

            it("treats a duplicate as its own concurrent init when the profile exists", async () => {
                const { service, insert } = createFixture({
                    insertErrors: [duplicateKey()],
                    ownProfileExists: true,
                });

                await expect(service.create("user-1")).resolves.toBeUndefined();
                expect(insert).toHaveBeenCalledTimes(1);
                expect(mockedGenerateUsername).toHaveBeenCalledTimes(1);
            });

            it("gives up after a bounded number of candidates", async () => {
                const { service, insert } = createFixture({
                    taken: () => true,
                });

                await expect(service.create("user-1")).rejects.toMatchObject({
                    status: 500,
                });
                expect(insert).not.toHaveBeenCalled();
                expect(mockedGenerateUsername).toHaveBeenCalledTimes(5);
            });
        });

        it("rejects a reserved address with 400", async () => {
            const { service, profileRepository } = fixtureFor({
                userId: "user-1",
                username: "old",
                slug: "old",
            });

            await expect(
                service.update("user-1", { username: "Admin" }),
            ).rejects.toMatchObject({ status: 400 });
            expect(profileRepository.save).not.toHaveBeenCalled();
        });

        it("rejects an address already used by another profile", async () => {
            const exists = jest
                .fn()
                .mockResolvedValueOnce(false)
                .mockResolvedValueOnce(true);
            const { service, profileRepository } = fixtureFor(
                { userId: "user-1", username: "old", slug: "old" },
                { exists },
            );

            await expect(
                service.update("user-1", { username: "Cassio" }),
            ).rejects.toMatchObject({ status: 400 });
            expect(exists).toHaveBeenLastCalledWith({
                where: { slug: "cassio", userId: Not("user-1") },
            });
            expect(profileRepository.save).not.toHaveBeenCalled();
        });

        it("rejects a change made inside the 30-day cooldown", async () => {
            const { service } = fixtureFor({
                userId: "user-1",
                username: "old",
                slug: "old",
                usernameLastUpdatedAt: new Date(Date.now() - 20 * DAY),
            });

            await expect(
                service.update("user-1", { username: "newname" }),
            ).rejects.toMatchObject({
                status: 400,
                message:
                    "Username updated in the last 30 days. Please try again later.",
            });
        });

        it("allows a change once the 30 days are over", async () => {
            const { service, profileRepository } = fixtureFor({
                userId: "user-1",
                username: "old",
                slug: "old",
                usernameLastUpdatedAt: new Date(Date.now() - 40 * DAY),
            });

            await service.update("user-1", { username: "newname" });

            expect(profileRepository.save).toHaveBeenCalledWith(
                expect.objectContaining({
                    username: "newname",
                    slug: "newname",
                }),
            );
        });

        it("neither checks nor starts the cooldown in the first 7 days", async () => {
            const { service, stored } = fixtureFor({
                userId: "user-1",
                username: "firstname",
                slug: "firstname",
                createdAt: new Date(Date.now() - 2 * DAY),
            });

            await service.update("user-1", { username: "secondname" });
            await service.update("user-1", { username: "thirdname" });

            expect(stored.username).toBe("thirdname");
            expect(stored.usernameLastUpdatedAt).toBeNull();
        });

        it("does not treat resending the current username as a change", async () => {
            const lastUpdated = new Date(Date.now() - DAY);
            const { service, profileRepository, stored } = fixtureFor({
                userId: "user-1",
                username: "cassio",
                slug: "cassio",
                usernameLastUpdatedAt: lastUpdated,
            });

            await service.update("user-1", { username: "cassio" });

            expect(profileRepository.exists).not.toHaveBeenCalled();
            expect(stored.usernameLastUpdatedAt).toBe(lastUpdated);
            expect(stored.slug).toBe("cassio");
        });

        it("lets the owner change only the letter case of the username", async () => {
            const { service, profileRepository } = fixtureFor({
                userId: "user-1",
                username: "Cassio",
                slug: "cassio",
                usernameLastUpdatedAt: new Date(Date.now() - 40 * DAY),
            });

            await service.update("user-1", { username: "cassio" });

            expect(profileRepository.exists).toHaveBeenNthCalledWith(1, {
                where: { username: "cassio", userId: Not("user-1") },
            });
            expect(profileRepository.save).toHaveBeenCalledWith(
                expect.objectContaining({ username: "cassio", slug: "cassio" }),
            );
        });

        it("keeps a backfilled -2 address when only the bio changes", async () => {
            const { service, profileRepository } = fixtureFor({
                userId: "user-1",
                username: "cassio",
                slug: "cassio-2",
            });

            await service.update("user-1", { bio: "new bio" });

            expect(profileRepository.exists).not.toHaveBeenCalled();
            expect(profileRepository.save).toHaveBeenCalledWith(
                expect.objectContaining({ bio: "new bio", slug: "cassio-2" }),
            );
        });

        it("answers a duplicate-key race as a taken username", async () => {
            const saveError = new QueryFailedError("UPDATE `profile`", [], {
                code: "ER_DUP_ENTRY",
            } as never);
            const { service } = fixtureFor(
                { userId: "user-1", username: "old", slug: "old" },
                { saveError },
            );

            await expect(
                service.update("user-1", { username: "newname" }),
            ).rejects.toMatchObject({
                status: 400,
                message: "A profile with the same username already exists",
            });
        });

        describe("checkSlugAvailability", () => {
            it("reports an out-of-rule length as invalid instead of throwing", async () => {
                const { service, profileRepository } = fixtureFor({});

                await expect(
                    service.checkSlugAvailability("user-1", "ab"),
                ).resolves.toEqual({
                    available: false,
                    slug: "ab",
                    reason: "invalid",
                });
                expect(profileRepository.exists).not.toHaveBeenCalled();
            });

            it("accepts a three-character username", async () => {
                const { service } = fixtureFor({});

                await expect(
                    service.checkSlugAvailability("user-1", "abc"),
                ).resolves.toEqual({
                    available: true,
                    slug: "abc",
                    reason: null,
                });
            });

            it("counts a surrogate pair as one character like the update DTO", async () => {
                const { service } = fixtureFor({});

                await expect(
                    service.checkSlugAvailability("user-1", "a😀"),
                ).resolves.toMatchObject({
                    available: false,
                    reason: "invalid",
                });
                await expect(
                    service.checkSlugAvailability("user-1", "ab😀"),
                ).resolves.toMatchObject({ available: true, reason: null });
                await expect(
                    service.checkSlugAvailability(
                        "user-1",
                        `a${"😀".repeat(10)}`,
                    ),
                ).resolves.toMatchObject({ available: true, reason: null });
            });

            it("returns the stored address for the viewer's current username", async () => {
                const { service, profileRepository } = fixtureFor({
                    userId: "user-1",
                    username: "player.one",
                    slug: "player-one-2",
                });

                await expect(
                    service.checkSlugAvailability("user-1", "player.one"),
                ).resolves.toEqual({
                    available: true,
                    slug: "player-one-2",
                    reason: null,
                });
                expect(profileRepository.exists).not.toHaveBeenCalled();
            });

            it("accepts the viewer's current reserved username unchanged", async () => {
                const { service } = fixtureFor({
                    userId: "user-1",
                    username: "Admin",
                    slug: null,
                });

                await expect(
                    service.checkSlugAvailability("user-1", "Admin"),
                ).resolves.toEqual({
                    available: true,
                    slug: null,
                    reason: null,
                });
            });

            it("reports a reserved address", async () => {
                const { service } = fixtureFor({});

                await expect(
                    service.checkSlugAvailability("user-1", "Admin"),
                ).resolves.toEqual({
                    available: false,
                    slug: "admin",
                    reason: "reserved",
                });
            });

            it("reports an address used by another profile as taken", async () => {
                const { service, profileRepository } = fixtureFor(
                    {},
                    { exists: jest.fn(async () => true) },
                );

                await expect(
                    service.checkSlugAvailability("user-1", "cassio"),
                ).resolves.toEqual({
                    available: false,
                    slug: "cassio",
                    reason: "taken",
                });
                // One unique-key lookup each: an OR of both would scan every profile.
                expect(profileRepository.exists).toHaveBeenCalledWith({
                    where: { username: "cassio", userId: Not("user-1") },
                });
                expect(profileRepository.exists).toHaveBeenCalledWith({
                    where: { slug: "cassio", userId: Not("user-1") },
                });
            });

            it("keeps the viewer's own address available", async () => {
                const { service } = fixtureFor({});

                await expect(
                    service.checkSlugAvailability("user-1", "cassio"),
                ).resolves.toEqual({
                    available: true,
                    slug: "cassio",
                    reason: null,
                });
            });

            it("allows a username with no latin address", async () => {
                const { service } = fixtureFor({});

                await expect(
                    service.checkSlugAvailability("user-1", "日本語テスト"),
                ).resolves.toEqual({
                    available: true,
                    slug: null,
                    reason: null,
                });
            });
        });
    });
});
