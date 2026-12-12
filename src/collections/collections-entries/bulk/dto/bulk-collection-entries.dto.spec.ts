import "reflect-metadata";
import {
    BadRequestException,
    Body,
    Controller,
    Post,
    ValidationPipe,
} from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { Test } from "@nestjs/testing";
import { BulkCollectionEntriesDto } from "./bulk-collection-entries.dto";
import type { INestApplication } from "@nestjs/common";

// Mirrors main.ts: ValidationPipe({ transform, enableImplicitConversion }).
const pipe = new ValidationPipe({
    transform: true,
    transformOptions: { enableImplicitConversion: true },
});

function transform(payload: object): Promise<BulkCollectionEntriesDto> {
    return pipe.transform(payload, {
        type: "body",
        metatype: BulkCollectionEntriesDto,
    }) as Promise<BulkCollectionEntriesDto>;
}

const favorite = (isFavorite: unknown) => ({
    entryIds: ["entry-a"],
    action: { type: "favorite", isFavorite },
});

describe("BulkCollectionEntriesDto", () => {
    it("accepts only a JSON boolean isFavorite", async () => {
        await expect(transform(favorite(false))).resolves.toMatchObject({
            action: { type: "favorite", isFavorite: false },
        });
        await expect(transform(favorite("false"))).rejects.toBeInstanceOf(
            BadRequestException,
        );
        await expect(transform(favorite("true"))).rejects.toBeInstanceOf(
            BadRequestException,
        );
    });

    it("rejects an explicit null selection", async () => {
        for (const payload of [
            { entryIds: null, action: { type: "remove" } },
            { filters: null, action: { type: "remove" } },
            { entryIds: null, filters: {}, action: { type: "remove" } },
            {
                entryIds: ["entry-a"],
                filters: null,
                action: { type: "remove" },
            },
        ]) {
            await expect(transform(payload)).rejects.toBeInstanceOf(
                BadRequestException,
            );
        }
    });

    it("rejects a non-object action", async () => {
        await expect(
            transform({ entryIds: ["entry-a"], action: [] }),
        ).rejects.toBeInstanceOf(BadRequestException);
        await expect(
            transform({ entryIds: ["entry-a"], action: "remove" }),
        ).rejects.toBeInstanceOf(BadRequestException);
    });
});

@Controller("bulk-dto-test")
class BulkDtoTestController {
    @Post()
    create(@Body() dto: BulkCollectionEntriesDto) {
        return dto;
    }
}

describe("Bulk action OpenAPI schemas", () => {
    let app: INestApplication;

    beforeAll(async () => {
        const module = await Test.createTestingModule({
            controllers: [BulkDtoTestController],
        }).compile();
        app = module.createNestApplication();
        await app.init();
    });

    afterAll(async () => {
        await app.close();
    });

    it("accepts only its own type value per action schema", () => {
        const document = SwaggerModule.createDocument(
            app,
            new DocumentBuilder().setTitle("test").setVersion("1").build(),
        );
        const schemas = document.components?.schemas as Record<string, any>;

        const expected: Record<string, string> = {
            BulkStatusActionDto: "status",
            BulkCollectionsActionDto: "collections",
            BulkFavoriteActionDto: "favorite",
            BulkVisibilityActionDto: "visibility",
            BulkRemoveActionDto: "remove",
        };
        for (const [name, type] of Object.entries(expected)) {
            expect(schemas[name].properties.type.enum).toEqual([type]);
        }
    });
});
