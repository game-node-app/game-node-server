import { PostsService } from "./posts.service";
import { ContentTranslationSourceType } from "../translation/translation.registry";

describe("post translation enqueue", () => {
    test("enqueues the created post after the transaction commits", async () => {
        const events: string[] = [];
        const repository = {
            create: jest.fn((post) => post),
            manager: {
                transaction: jest.fn(
                    async (action: (manager: any) => Promise<any>) => {
                        const saved = await action({
                            queryRunner: { isTransactionActive: true },
                            connection: { options: {} },
                            query: async () => ({ insertId: 1 }),
                            getRepository: () => ({
                                save: async (post: any) => {
                                    events.push("inserted");
                                    return { ...post, id: "post" };
                                },
                            }),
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
        const service = new PostsService(
            repository as any,
            {} as any,
            { register: jest.fn() } as any,
            contentTranslation as any,
        );

        const created = await service.create("user", {
            gameId: 1,
            content: "<p>Hi</p>",
        });

        expect(created.id).toBe("post");
        expect(events).toEqual([
            "inserted",
            "committed",
            "translation-enqueued",
        ]);
        expect(contentTranslation.enqueue).toHaveBeenCalledWith(
            ContentTranslationSourceType.POST,
            "post",
        );
    });
});
