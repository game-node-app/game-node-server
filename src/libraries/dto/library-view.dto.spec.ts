import "reflect-metadata";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { CreateLibraryViewDto } from "./create-library-view.dto";
import { UpdateLibraryViewDto } from "./update-library-view.dto";

type LibraryViewDto = CreateLibraryViewDto | UpdateLibraryViewDto;

// Mirrors the global ValidationPipe in main.ts.
async function errorsFor(type: new () => LibraryViewDto, body: object) {
    const instance = plainToInstance(type, body, {
        enableImplicitConversion: true,
    });
    return validate(instance, { forbidUnknownValues: false });
}

describe("library view DTO strict validation", () => {
    describe.each([
        {
            label: "create",
            type: CreateLibraryViewDto,
            valid: { name: "View", query: "" },
        },
        {
            label: "update",
            type: UpdateLibraryViewDto,
            valid: {},
        },
    ])("$label", ({ type, valid }) => {
        it("accepts JSON booleans for both flags", async () => {
            for (const property of ["isDefault", "showInSidebar"]) {
                for (const value of [true, false]) {
                    expect(
                        await errorsFor(type, {
                            ...valid,
                            [property]: value,
                        }),
                    ).toHaveLength(0);
                }
            }
        });

        it("rejects non-boolean flags instead of coercing them to false", async () => {
            for (const property of ["isDefault", "showInSidebar"]) {
                for (const value of ["tru", "true", 1, 0, null]) {
                    const errors = await errorsFor(type, {
                        ...valid,
                        [property]: value,
                    });
                    expect(
                        errors.some((error) => error.property === property),
                    ).toBe(true);
                }
            }
        });

        it("rejects an explicit null name or query but allows omitted fields", async () => {
            for (const property of ["name", "query"]) {
                const errors = await errorsFor(type, {
                    ...valid,
                    [property]: null,
                });
                expect(
                    errors.some((error) => error.property === property),
                ).toBe(true);
            }
            expect(await errorsFor(type, valid)).toHaveLength(0);
        });
    });
});
