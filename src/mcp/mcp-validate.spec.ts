import type { CallToolResult } from "@modelcontextprotocol/server";
import { ImporterBatchImportRequestDto } from "../importer/dto/importer-batch-import-request.dto";
import { CollectionEntryStatus } from "../collections/collections-entries/collections-entries.constants";
import { validateDto } from "./mcp-validate";

describe("validateDto", () => {
    it("returns a transformed DTO on success", async () => {
        const dto = await validateDto(ImporterBatchImportRequestDto, {
            externalGameIds: [1, 2],
            status: CollectionEntryStatus.PLAYING,
        });
        expect(dto).toBeInstanceOf(ImporterBatchImportRequestDto);
        expect(dto).toMatchObject({
            externalGameIds: [1, 2],
            status: "playing",
        });
    });

    it("accepts importAll without a selection list", async () => {
        const dto = await validateDto(ImporterBatchImportRequestDto, {
            importAll: true,
        });
        expect(dto).toBeInstanceOf(ImporterBatchImportRequestDto);
    });

    it("runs the custom cross-field validator", async () => {
        const result = (await validateDto(ImporterBatchImportRequestDto, {
            importAll: true,
            externalGameIds: [1],
        })) as CallToolResult;
        expect(result).not.toBeInstanceOf(ImporterBatchImportRequestDto);
        expect(result.isError).toBe(true);
        expect(result.content[0]).toMatchObject({
            text: "selection: Provide externalGameIds or importAll=true, but not both",
        });
    });

    it("names the first invalid field", async () => {
        const result = (await validateDto(ImporterBatchImportRequestDto, {
            externalGameIds: ["not-a-number"],
            collectionIds: "not-an-array",
        })) as CallToolResult;
        expect(result.isError).toBe(true);
        expect(result.content[0]).toMatchObject({
            text: expect.stringMatching(/^externalGameIds: /),
        });
    });
});
