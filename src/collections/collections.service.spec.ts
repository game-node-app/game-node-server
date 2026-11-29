import { ValidationPipe } from "@nestjs/common";
import { CollectionsService } from "./collections.service";
import { UpdateCollectionDto } from "./dto/update-collection.dto";

describe("collection update mass assignment", () => {
    test("ignores body keys that are not editable collection fields", async () => {
        const collection = {
            id: "own",
            name: "Mine",
            libraryUserId: "user",
            isPublic: true,
            isFeatured: false,
        };
        const repository = {
            findOne: jest.fn(async () => collection),
            merge: jest.fn((target, input) => Object.assign(target, input)),
            save: jest.fn(async (entity) => entity),
        };
        const service = new CollectionsService(
            {
                manager: {
                    transaction: (action: (manager: any) => Promise<any>) =>
                        action({ getRepository: () => repository }),
                },
            } as any,
            {} as any,
            undefined,
            {} as any,
        );
        // Same options as the global pipe in main.ts, which keeps unknown keys.
        const dto = await new ValidationPipe({
            transform: true,
            transformOptions: { enableImplicitConversion: true },
        }).transform(
            { name: "Renamed", id: "victim", libraryUserId: "victim" },
            { type: "body", metatype: UpdateCollectionDto },
        );

        await service.update("user", "own", dto);

        expect(repository.save).toHaveBeenCalledWith(
            expect.objectContaining({
                id: "own",
                libraryUserId: "user",
                name: "Renamed",
            }),
        );
    });
});
