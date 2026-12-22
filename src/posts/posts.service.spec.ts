import { Logger } from "@nestjs/common";
import { PostsService } from "./posts.service";
import { ContentTranslationSourceType } from "../translation/translation.registry";
import { Post } from "./entity/post.entity";
import { PostCapture } from "./entity/post-capture.entity";
import { UserPlaytime } from "../playtime/entity/user-playtime.entity";
import { Capture } from "../captures/entities/capture.entity";

describe("post translation enqueue", () => {
    function createHarness(options: {
        linksFind?: () => Promise<unknown>;
        hydrateCaptures?: jest.Mock;
    } = {}) {
        const events: string[] = [];
        const getRepository = (entity: unknown) => {
            if (entity === Post) {
                return {
                    save: async (post: any) => {
                        events.push("inserted");
                        return { ...post, id: "post" };
                    },
                };
            }
            if (entity === PostCapture) {
                return {
                    find: options.linksFind ?? (async () => []),
                };
            }
            if (entity === UserPlaytime) {
                return {
                    find: async () => [],
                };
            }
            if (entity === Capture) {
                return { find: async () => [] };
            }
            return {};
        };
        const repository = {
            create: jest.fn((post) => post),
            manager: {
                getRepository,
                transaction: jest.fn(
                    async (action: (manager: any) => Promise<any>) => {
                        const saved = await action({
                            queryRunner: { isTransactionActive: true },
                            connection: { options: {} },
                            query: async () => ({ insertId: 1 }),
                            getRepository,
                        });
                        events.push("committed");
                        return saved;
                    },
                ),
            },
        };
        const contentTranslation = {
            enqueue: jest.fn(async () => {
                events.push("translation-enqueued");
            }),
        };
        const activities = {
            register: jest.fn(() => {
                events.push("activity-registered");
            }),
        };
        const guild = {
            enqueueEvaluation: jest.fn(() => {
                events.push("guild-evaluation");
            }),
        };
        const capturesService = {
            hydrateCaptures:
                options.hydrateCaptures ??
                jest.fn(async () => {
                    events.push("hydrated");
                    return [];
                }),
        };
        const service = new PostsService(
            repository as any,
            activities as any,
            contentTranslation as any,
            capturesService as any,
            undefined,
            guild as any,
        );
        return { service, events, contentTranslation, activities, guild };
    }

    test("enqueues the created post after the transaction commits", async () => {
        const { service, events, contentTranslation } = createHarness();

        const created = await service.create("user", {
            gameId: 1,
            content: "<p>Hi</p>",
        });

        expect(created.id).toBe("post");
        expect(events).toEqual([
            "inserted",
            "committed",
            "translation-enqueued",
            "activity-registered",
            "guild-evaluation",
        ]);
        expect(contentTranslation.enqueue).toHaveBeenCalledWith(
            ContentTranslationSourceType.POST,
            "post",
        );
    });

    test("runs side effects before hydration and logs a hydration failure", async () => {
        const warn = jest
            .spyOn(Logger.prototype, "warn")
            .mockImplementation(() => undefined);
        try {
            const { service, events, activities, guild } = createHarness({
                linksFind: async () => {
                    events.push("hydration-started");
                    throw new Error("hydration failed");
                },
            });

            const created = await service.create("user", {
                gameId: 1,
                content: "<p>Hi</p>",
            });

            expect(created.id).toBe("post");
            expect(created.captures).toEqual([]);
            expect(activities.register).toHaveBeenCalledTimes(1);
            expect(guild.enqueueEvaluation).toHaveBeenCalledWith(
                "user",
                "post",
            );
            expect(events).toEqual([
                "inserted",
                "committed",
                "translation-enqueued",
                "activity-registered",
                "guild-evaluation",
                "hydration-started",
            ]);
            expect(warn).toHaveBeenCalledTimes(1);
            expect(warn.mock.calls[0][0]).toContain(
                "Could not hydrate captures for created post post",
            );
            expect(warn.mock.calls[0][0]).toContain("hydration failed");
        } finally {
            warn.mockRestore();
        }
    });
});
