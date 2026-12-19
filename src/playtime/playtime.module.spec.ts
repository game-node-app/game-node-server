import { MODULE_METADATA } from "@nestjs/common/constants";
import { getRepositoryToken } from "@nestjs/typeorm";
import { PlaytimeModule } from "./playtime.module";
import { UserPlaytimeStreamAlias } from "./entity/user-playtime-stream-alias.entity";
import { UserPlaytimeStreamState } from "./entity/user-playtime-stream-state.entity";

describe("PlaytimeModule", () => {
    it("registers stream entities with TypeORM autoLoadEntities", () => {
        const imports: Array<{
            providers?: Array<{ provide: unknown }>;
        }> = Reflect.getMetadata(MODULE_METADATA.IMPORTS, PlaytimeModule);
        const repositoryTokens = imports.flatMap(
            (entry) =>
                entry.providers?.map((provider) => provider.provide) ?? [],
        );

        expect(repositoryTokens).toEqual(
            expect.arrayContaining([
                getRepositoryToken(UserPlaytimeStreamState),
                getRepositoryToken(UserPlaytimeStreamAlias),
            ]),
        );
    });
});
