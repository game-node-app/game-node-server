import "reflect-metadata";
import { resolve } from "node:path";
import { DataSource } from "typeorm";
import { testEnvironment } from "../../test/igdb/helpers/test-environment";
import { ContentTranslation } from "./entity/content-translation.entity";
import {
    ContentTranslationSourceType,
    SUPPORTED_LOCALES,
    TRANSLATION_SOURCES,
} from "./translation.registry";

describe("translation registry", () => {
    let source: DataSource;

    beforeAll(async () => {
        source = await new DataSource({
            ...testEnvironment(process.env).mysql,
            entities: [resolve(__dirname, "../**/*.entity.ts")],
        }).initialize();
    });

    afterAll(async () => {
        if (source?.isInitialized) await source.destroy();
    });

    it("covers exactly the source types and locales in the contract", () => {
        expect(Object.keys(TRANSLATION_SOURCES).sort()).toEqual(
            Object.values(ContentTranslationSourceType).sort(),
        );
        expect(SUPPORTED_LOCALES).toEqual(["en", "pt-BR"]);
    });

    it.each(Object.values(ContentTranslationSourceType))(
        "%s maps to columns that exist on its entity and cascade with it",
        (sourceType) => {
            const entry = TRANSLATION_SOURCES[sourceType];
            const entityMetadata = source.getMetadata(entry.entity);
            const translationMetadata = source.getMetadata(ContentTranslation);

            expect(
                entityMetadata.findColumnWithPropertyName(entry.textColumn),
            ).toBeDefined();
            expect(
                entityMetadata.primaryColumns.map(
                    ({ propertyName }) => propertyName,
                ),
            ).toContain(entry.idColumn);
            expect(
                translationMetadata.findColumnWithPropertyName(entry.fkColumn),
            ).toBeDefined();

            const relation = translationMetadata.relations.find(
                (candidate) =>
                    candidate.inverseEntityMetadata === entityMetadata &&
                    candidate.joinColumns.some(
                        ({ propertyName }) => propertyName === entry.fkColumn,
                    ),
            );
            expect(relation?.onDelete).toBe("CASCADE");
        },
    );
});
