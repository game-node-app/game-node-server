import "reflect-metadata";
import { ValidationPipe } from "@nestjs/common";
import { CaptureFeedQueryDto } from "./capture.dto";

const pipe = new ValidationPipe({
    transform: true,
    transformOptions: { enableImplicitConversion: true },
});

const transform = (query: object) =>
    pipe.transform(query, {
        type: "query",
        metatype: CaptureFeedQueryDto,
    }) as Promise<CaptureFeedQueryDto>;

describe("CaptureFeedQueryDto", () => {
    it("keeps an omitted offset apart from an explicit zero", async () => {
        expect((await transform({})).offset).toBeUndefined();
        expect((await transform({ offset: "0" })).offset).toBe(0);
        expect((await transform({ offset: "20" })).offset).toBe(20);
    });
});
