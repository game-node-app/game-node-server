import "reflect-metadata";
import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { GetFeedDto } from "./get-feed.dto";

const pipe = new ValidationPipe({
    transform: true,
    transformOptions: { enableImplicitConversion: true },
});

const transform = (query: object) =>
    pipe.transform(query, {
        type: "query",
        metatype: GetFeedDto,
    }) as Promise<GetFeedDto>;

describe("GetFeedDto", () => {
    it("defaults criteria to all and limit to 10", async () => {
        const dto = await transform({});
        expect(dto.criteria).toBe("all");
        expect(dto.limit).toBe(10);
    });

    it("clamps limit to 50", async () => {
        const dto = await transform({ limit: "500" });
        expect(dto.limit).toBe(50);
    });

    it.each([
        ["criteria", { criteria: "friends" }],
        ["limit", { limit: "0" }],
        ["postId", { postId: "not-a-uuid" }],
    ])("rejects invalid %s", async (_label, query) => {
        await expect(transform(query)).rejects.toBeInstanceOf(
            BadRequestException,
        );
    });
});
