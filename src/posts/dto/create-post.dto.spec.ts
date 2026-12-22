import "reflect-metadata";
import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { CreatePostDto } from "./create-post.dto";

const pipe = new ValidationPipe({
    transform: true,
    transformOptions: { enableImplicitConversion: true },
});

const transform = (body: object) =>
    pipe.transform(body, {
        type: "body",
        metatype: CreatePostDto,
    }) as Promise<CreatePostDto>;

const id = (n: number) =>
    `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("CreatePostDto", () => {
    it("accepts existing content + gameId callers", async () => {
        const dto = await transform({ content: "<p>Hi</p>", gameId: 1 });
        expect(dto.content).toBe("<p>Hi</p>");
        expect(dto.gameId).toBe(1);
    });

    it("defaults omitted content to an empty string", async () => {
        const dto = await transform({ gameId: 1, captureIds: [id(1)] });
        expect(dto.content).toBe("");
        expect(dto.captureIds).toEqual([id(1)]);
    });

    it("accepts makeCapturesPublic and ten captures", async () => {
        const captureIds = Array.from({ length: 10 }, (_, index) =>
            id(index + 1),
        );
        const dto = await transform({
            gameId: 1,
            captureIds,
            makeCapturesPublic: true,
        });
        expect(dto.captureIds).toEqual(captureIds);
        expect(dto.makeCapturesPublic).toBe(true);
    });

    it("keeps an explicit refusal and an omitted consent", async () => {
        expect(
            (await transform({ gameId: 1, makeCapturesPublic: false }))
                .makeCapturesPublic,
        ).toBe(false);
        expect(
            (await transform({ gameId: 1 })).makeCapturesPublic,
        ).toBeUndefined();
    });

    it.each([
        [
            "eleven ids",
            {
                gameId: 1,
                captureIds: Array.from({ length: 11 }, (_, i) => id(i + 1)),
            },
        ],
        [
            "duplicates differing only in case",
            { gameId: 1, captureIds: [id(1), id(1).toUpperCase()] },
        ],
        ["non-uuid ids", { gameId: 1, captureIds: ["nope"] }],
        // Implicit conversion would read any text, "false" included, as consent.
        ["text consent", { gameId: 1, makeCapturesPublic: "false" }],
        ["numeric consent", { gameId: 1, makeCapturesPublic: 1 }],
    ])("rejects %s", async (_label, body) => {
        await expect(transform(body)).rejects.toBeInstanceOf(
            BadRequestException,
        );
    });
});
