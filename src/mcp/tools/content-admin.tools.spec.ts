import { ConflictException } from "@nestjs/common";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { Queue } from "bullmq";
import { z } from "zod";
import { AchievementsAdminService } from "../../achievements/achievements-admin.service";
import { AchievementsCodeService } from "../../achievements/achievements-code.service";
import {
    CreateAchievementDefinitionDto,
    CreateAchievementEventDto,
    UpdateAchievementDefinitionDto,
} from "../../achievements/dto/achievement-admin.dto";
import { CreateAchievementCodeRequestDto } from "../../achievements/dto/create-achievement-code.dto";
import { AwardsAdminService } from "../../awards/admin/awards-admin.service";
import { AddCategorySuggestionDto } from "../../awards/dto/add-category-suggestion.dto";
import { CreateUpdateAwardsCategoryDto } from "../../awards/dto/create-update-awards-category.dto";
import { CreateUpdateAwardsEventDto } from "../../awards/dto/create-update-awards-event.dto";
import { SubmitExternalGameDto } from "../../game/external-game/dto/submit-external-game.dto";
import { EGameExternalGameCategory } from "../../game/game-repository/game-repository.constants";
import { ExternalGameService } from "../../game/external-game/external-game.service";
import {
    CreateGuildEventDto,
    CreateGuildRewardDto,
    UpdateGuildRewardDto,
} from "../../guild/dto/guild-admin.dto";
import { CreateGuildBountyDto } from "../../guild/dto/guild-bounties.dto";
import {
    CreateGuildEmporiumItemDto,
    UpdateGuildEmporiumItemDto,
} from "../../guild/dto/guild-emporium.dto";
import { GuildAdminService } from "../../guild/guild-admin.service";
import { GuildBountiesService } from "../../guild/guild-bounties.service";
import { GuildEmporiumService } from "../../guild/guild-emporium.service";
import { RecapWindowService } from "../../recap/recap-window.service";
import { EUserRoles } from "../../utils/constants";
import { MCP_TOOL_SCOPES } from "../mcp.constants";
import { registerTools } from "../mcp-registry";
import type {
    McpRegistryDeps,
    McpToolContext,
    McpToolDef,
} from "../mcp-registry";
import { ContentAdminTools } from "./content-admin.tools";

const auth = { getLockoutStates: jest.fn() };
const auditLog = {
    insert: jest.fn(async () => ({
        identifiers: [],
        generatedMaps: [],
        raw: [],
    })),
    update: jest.fn(async () => ({
        affected: 1,
        generatedMaps: [],
        raw: [],
    })),
};

/** Captures what the registry registers, so roles, confirm and annotations run real code. */
function register(defs: McpToolDef[], ctx: McpToolContext) {
    const registered = new Map<
        string,
        {
            config: any;
            handler: (input: any) => Promise<CallToolResult>;
        }
    >();
    const server = {
        registerTool: (name: string, config: unknown, handler: any) => {
            registered.set(name, { config, handler });
        },
    };
    registerTools(server as never, ctx, defs, {
        authService: auth as unknown as McpRegistryDeps["authService"],
        throttlerStorage: {
            increment: jest.fn(async () => ({ isBlocked: false })),
        } as never,
        auditLog: auditLog as unknown as McpRegistryDeps["auditLog"],
    });
    return registered;
}

const text = (result: CallToolResult) => {
    const [first] = result.content;
    return first?.type === "text" ? first.text : "";
};

const EVENT_ID = "11111111-1111-4111-8111-111111111111";
const BOUNTY_ID = "22222222-2222-4222-8222-222222222222";
const DEFINITION_ID = "spooky-hunter";

const eventInput = {
    action: "create",
    slug: "metroidvania-month-2026",
    title: "Metroidvania Month",
    description: "Finish a metroidvania this month.",
    rank: "D",
    xp_reward: 400,
    objective_type: "finish_game",
    starts_at: "2026-12-01T00:00:00.000Z",
    ends_at: "2026-12-31T00:00:00.000Z",
};

const bountyInput = {
    action: "create",
    slug: "spooky-october-2026",
    title: "Spooky October",
    description: "Finish a horror game this month.",
    objective_type: "finish_game",
    target_total: 500,
    max_user_contribution_cap: 10,
    starts_at: "2026-10-01T00:00:00.000Z",
    ends_at: "2026-10-31T00:00:00.000Z",
    translations: [
        { locale: "en", title: "Spooky October", description: "Finish one." },
        {
            locale: "pt-BR",
            title: "Outubro Assombrado",
            description: "Termine um.",
        },
    ],
};

describe("ContentAdminTools", () => {
    const guildAdmin = {
        listEvents: jest.fn(),
        getEvent: jest.fn(),
        createEvent: jest.fn(),
        updateEvent: jest.fn(),
        publishEvent: jest.fn(),
        archiveEvent: jest.fn(),
        listRewards: jest.fn(),
        createReward: jest.fn(),
        updateReward: jest.fn(),
    };
    const emporium = {
        listAdminItems: jest.fn(),
        createAdminItem: jest.fn(),
        updateAdminItem: jest.fn(),
    };
    const bounties = {
        listAdminBounties: jest.fn(),
        getAdminBounty: jest.fn(),
        createAdminBounty: jest.fn(),
        updateAdminBounty: jest.fn(),
        publishAdminBounty: jest.fn(),
        archiveAdminBounty: jest.fn(),
    };
    const achievementsAdmin = {
        getMetrics: jest.fn(),
        findDefinitions: jest.fn(),
        findEvents: jest.fn(),
        findDefinitionOrFail: jest.fn(),
        findEventOrFail: jest.fn(),
        createDefinition: jest.fn(),
        updateDefinition: jest.fn(),
        deleteDefinition: jest.fn(),
        publishDefinition: jest.fn(),
        archiveDefinition: jest.fn(),
        simulateDefinition: jest.fn(),
        createEvent: jest.fn(),
        updateEvent: jest.fn(),
        deleteEvent: jest.fn(),
        publishEvent: jest.fn(),
        archiveEvent: jest.fn(),
    };
    const codes = { create: jest.fn() };
    const awardsAdmin = {
        createAwardsEvent: jest.fn(),
        createOrUpdateAwardsCategory: jest.fn(),
        addCategorySuggestion: jest.fn(),
        removeCategorySuggestion: jest.fn(),
    };
    const recap = { setRecapEdition: jest.fn() };
    const externalGame = { findAll: jest.fn(), submit: jest.fn() };
    const queue = { getJob: jest.fn(), add: jest.fn() };
    const editor: McpToolContext = {
        userId: "editor",
        roles: [EUserRoles.EDITOR],
    };
    const admin: McpToolContext = {
        userId: "admin",
        roles: [EUserRoles.ADMIN],
    };
    let service: ContentAdminTools;

    beforeEach(() => {
        jest.resetAllMocks();
        service = new ContentAdminTools(
            guildAdmin as unknown as GuildAdminService,
            emporium as unknown as GuildEmporiumService,
            bounties as unknown as GuildBountiesService,
            achievementsAdmin as unknown as AchievementsAdminService,
            codes as unknown as AchievementsCodeService,
            awardsAdmin as unknown as AwardsAdminService,
            recap as unknown as RecapWindowService,
            externalGame as unknown as ExternalGameService,
            queue as unknown as Queue,
        );
        auth.getLockoutStates.mockResolvedValue(new Map());
        achievementsAdmin.getMetrics.mockResolvedValue([]);
        achievementsAdmin.findDefinitions.mockResolvedValue([]);
        achievementsAdmin.findEvents.mockResolvedValue([]);
        achievementsAdmin.findDefinitionOrFail.mockResolvedValue({
            id: DEFINITION_ID,
            name: "Spooky Hunter",
        });
        achievementsAdmin.findEventOrFail.mockResolvedValue({
            id: EVENT_ID,
            name: "Spooky Season",
        });
    });

    it("exposes exactly the 19 content admin tools, each with an admin scope", () => {
        const defs = service.tools();
        expect(defs.map((def) => def.name).sort()).toEqual([
            "add_awards_category_suggestion",
            "create_awards_event",
            "generate_achievement_codes",
            "get_achievement_metrics",
            "get_guild_admin_item",
            "list_achievement_definitions",
            "list_achievement_events",
            "list_guild_admin_items",
            "manage_achievement_definition",
            "manage_achievement_event",
            "manage_guild_bounty",
            "manage_guild_emporium_item",
            "manage_guild_event",
            "manage_guild_reward",
            "remove_awards_category_suggestion",
            "set_recap_edition",
            "start_epic_namespace_fill",
            "submit_external_game_mapping",
            "upsert_awards_category",
        ]);
        for (const def of defs) {
            expect(MCP_TOOL_SCOPES[def.name]).toMatch(/^admin:(read|write)$/);
        }
    });

    it("lists guild and achievement tools for editors but keeps admin-only tools from them", () => {
        const editorNames = [...register(service.tools(), editor).keys()];
        expect(editorNames).toContain("manage_guild_event");
        expect(editorNames).toContain("manage_achievement_definition");
        expect(editorNames).not.toContain("generate_achievement_codes");
        expect(editorNames).not.toContain("create_awards_event");
        expect(editorNames).not.toContain("submit_external_game_mapping");

        const adminNames = [...register(service.tools(), admin).keys()];
        expect(adminNames).toContain("generate_achievement_codes");
        expect(adminNames).toContain("create_awards_event");
        expect(adminNames).toContain("submit_external_game_mapping");
    });

    describe("guild administration", () => {
        it("lets an editor create and then publish an event", async () => {
            guildAdmin.createEvent.mockResolvedValue({
                id: EVENT_ID,
                status: "draft",
            });
            guildAdmin.publishEvent.mockResolvedValue({
                id: EVENT_ID,
                status: "published",
            });
            const tools = register(service.tools(), editor);

            const created = await tools.get("manage_guild_event")!.handler({
                ...eventInput,
                translations: [
                    {
                        locale: "en",
                        title: "Metroidvania Month",
                        description: "Finish one.",
                    },
                ],
            });
            expect(created.isError).toBeUndefined();
            expect(guildAdmin.createEvent).toHaveBeenCalledWith(
                expect.any(CreateGuildEventDto),
            );
            expect(guildAdmin.createEvent.mock.calls[0][0]).toMatchObject({
                slug: "metroidvania-month-2026",
                rank: "D",
                xpReward: 400,
                objectiveType: "finish_game",
                startsAt: expect.any(Date),
            });

            const published = await tools.get("manage_guild_event")!.handler({
                action: "publish",
                id: EVENT_ID,
            });
            expect(guildAdmin.publishEvent).toHaveBeenCalledWith(EVENT_ID);
            expect(published.structuredContent).toMatchObject({
                status: "published",
            });
        });

        // The registry validates inputs with the def's zod schema; a missing field never reaches the handler.
        it("keeps objective_type in the registered event schema", () => {
            const def = service
                .tools()
                .find((tool) => tool.name === "manage_guild_event")!;
            const parsed = z.object(def.input).parse(eventInput);
            expect(parsed.objective_type).toBe("finish_game");
        });

        it("accepts an id-only publish payload for events and bounties", () => {
            const schema = (name: string) =>
                z.object(
                    service.tools().find((tool) => tool.name === name)!.input,
                );
            expect(
                schema("manage_guild_event").parse({
                    action: "publish",
                    id: EVENT_ID,
                }),
            ).toEqual({ action: "publish", id: EVENT_ID });
            expect(
                schema("manage_guild_bounty").parse({
                    action: "publish",
                    id: BOUNTY_ID,
                }),
            ).toEqual({ action: "publish", id: BOUNTY_ID });
        });

        it("returns the same conflict when publishing an archived bounty", async () => {
            bounties.publishAdminBounty.mockRejectedValue(
                new ConflictException("Archived bounties can't be published."),
            );
            const result = await register(service.tools(), editor)
                .get("manage_guild_bounty")!
                .handler({ action: "publish", id: BOUNTY_ID });
            expect(result.isError).toBe(true);
            expect(text(result)).toContain(
                "Archived bounties can't be published.",
            );
        });

        it("names the invalid field when the DTO rejects a payload", async () => {
            const withoutTitle: any = { ...eventInput };
            delete withoutTitle.title;
            const result = await register(service.tools(), editor)
                .get("manage_guild_event")!
                .handler(withoutTitle);
            expect(result.isError).toBe(true);
            expect(text(result)).toContain("title");
            expect(guildAdmin.createEvent).not.toHaveBeenCalled();
        });

        it("validates and dispatches rewards, emporium items and bounties", async () => {
            guildAdmin.createReward.mockResolvedValue({ id: "reward-1" });
            emporium.createAdminItem.mockResolvedValue({ id: "item-1" });
            bounties.createAdminBounty.mockResolvedValue({ id: BOUNTY_ID });
            const tools = register(service.tools(), editor);

            await tools.get("manage_guild_reward")!.handler({
                action: "create",
                key: "frame_metroidvania_2026",
                kind: "avatar_frame",
                rarity: "rare",
            });
            expect(guildAdmin.createReward).toHaveBeenCalledWith(
                expect.any(CreateGuildRewardDto),
            );

            await tools.get("manage_guild_emporium_item")!.handler({
                action: "create",
                reward_id: EVENT_ID,
                price_seals: 120,
                min_rank: "C",
            });
            expect(emporium.createAdminItem).toHaveBeenCalledWith(
                expect.any(CreateGuildEmporiumItemDto),
            );

            await tools.get("manage_guild_bounty")!.handler(bountyInput);
            expect(bounties.createAdminBounty).toHaveBeenCalledWith(
                expect.any(CreateGuildBountyDto),
            );
            expect(bounties.createAdminBounty.mock.calls[0][0]).toMatchObject({
                targetTotal: 500,
                maxUserContributionCap: 10,
                translations: expect.any(Array),
            });
        });

        it("accepts partial updates for rewards and emporium items", async () => {
            guildAdmin.updateReward.mockResolvedValue({ id: EVENT_ID });
            emporium.updateAdminItem.mockResolvedValue({ id: EVENT_ID });
            const schema = (name: string) =>
                z.object(
                    service.tools().find((tool) => tool.name === name)!.input,
                );
            expect(
                schema("manage_guild_reward").parse({
                    action: "update",
                    id: EVENT_ID,
                    is_active: false,
                }),
            ).toEqual({
                action: "update",
                id: EVENT_ID,
                is_active: false,
            });
            expect(
                schema("manage_guild_emporium_item").parse({
                    action: "update",
                    id: EVENT_ID,
                    price_seals: 50,
                }),
            ).toEqual({
                action: "update",
                id: EVENT_ID,
                price_seals: 50,
            });

            const tools = register(service.tools(), editor);
            await tools.get("manage_guild_reward")!.handler({
                action: "update",
                id: EVENT_ID,
                is_active: false,
            });
            expect(guildAdmin.updateReward).toHaveBeenCalledWith(
                EVENT_ID,
                expect.any(UpdateGuildRewardDto),
            );

            await tools.get("manage_guild_emporium_item")!.handler({
                action: "update",
                id: EVENT_ID,
                price_seals: 50,
            });
            expect(emporium.updateAdminItem).toHaveBeenCalledWith(
                EVENT_ID,
                expect.any(UpdateGuildEmporiumItemDto),
            );
        });

        it("still rejects create payloads missing required fields", async () => {
            const tools = register(service.tools(), editor);

            const reward = await tools.get("manage_guild_reward")!.handler({
                action: "create",
                rarity: "rare",
            });
            expect(reward.isError).toBe(true);
            expect(text(reward)).toContain("key");
            expect(guildAdmin.createReward).not.toHaveBeenCalled();

            const item = await tools
                .get("manage_guild_emporium_item")!
                .handler({ action: "create", is_active: false });
            expect(item.isError).toBe(true);
            expect(text(item)).toContain("rewardId");
            expect(emporium.createAdminItem).not.toHaveBeenCalled();
        });

        it("lists and reads events and bounties", async () => {
            guildAdmin.listEvents.mockResolvedValue([{ id: EVENT_ID }]);
            bounties.getAdminBounty.mockResolvedValue({ id: BOUNTY_ID });
            const tools = register(service.tools(), editor);

            const listed = await tools
                .get("list_guild_admin_items")!
                .handler({ kind: "event" });
            expect(listed.structuredContent).toEqual({
                kind: "event",
                items: [{ id: EVENT_ID }],
            });

            const read = await tools
                .get("get_guild_admin_item")!
                .handler({ kind: "bounty", id: BOUNTY_ID });
            expect(bounties.getAdminBounty).toHaveBeenCalledWith(BOUNTY_ID);
            expect(read.structuredContent).toEqual({ id: BOUNTY_ID });
        });
    });

    describe("achievement administration", () => {
        it("simulates a definition without granting or changing anything", async () => {
            achievementsAdmin.simulateDefinition.mockResolvedValue({
                value: 42,
                levels: [1],
            });
            const result = await register(service.tools(), editor)
                .get("manage_achievement_definition")!
                .handler({
                    action: "simulate",
                    id: DEFINITION_ID,
                    user_id: "33333333-3333-4333-8333-333333333333",
                });
            expect(result.structuredContent).toEqual({
                value: 42,
                levels: [1],
            });
            expect(achievementsAdmin.simulateDefinition).toHaveBeenCalledWith(
                DEFINITION_ID,
                "33333333-3333-4333-8333-333333333333",
            );
            expect(achievementsAdmin.createDefinition).not.toHaveBeenCalled();
            expect(achievementsAdmin.updateDefinition).not.toHaveBeenCalled();
            expect(achievementsAdmin.publishDefinition).not.toHaveBeenCalled();
        });

        it("creates and updates definitions through their DTOs", async () => {
            achievementsAdmin.createDefinition.mockResolvedValue({
                id: DEFINITION_ID,
            });
            achievementsAdmin.updateDefinition.mockResolvedValue({
                id: DEFINITION_ID,
            });
            const tools = register(service.tools(), editor);

            await tools.get("manage_achievement_definition")!.handler({
                action: "create",
                id: DEFINITION_ID,
                name: "Spooky Hunter",
                description: "Finish a horror game.",
                category: 2,
                metric: "finished_games",
                criteria: {},
                icon: { kind: "glyph", name: "spooky-hunter" },
                tiers: [{ threshold: 1, exp_reward: 50 }],
            });
            expect(achievementsAdmin.createDefinition).toHaveBeenCalledWith(
                expect.any(CreateAchievementDefinitionDto),
            );
            expect(
                achievementsAdmin.createDefinition.mock.calls[0][0],
            ).toMatchObject({
                id: DEFINITION_ID,
                category: 2,
                icon: { kind: "glyph", name: "spooky-hunter" },
                tiers: [{ threshold: 1, expReward: 50 }],
            });

            await tools.get("manage_achievement_definition")!.handler({
                action: "update",
                id: DEFINITION_ID,
                name: "Spooky Hunter II",
            });
            expect(achievementsAdmin.updateDefinition).toHaveBeenCalledWith(
                DEFINITION_ID,
                expect.any(UpdateAchievementDefinitionDto),
            );
        });

        it("previews an achievement event delete and only deletes with confirm", async () => {
            const tools = register(service.tools(), editor);

            const previewed = await tools
                .get("manage_achievement_event")!
                .handler({ action: "delete", id: EVENT_ID });
            expect(previewed.isError).toBeUndefined();
            expect(previewed.structuredContent).toEqual({
                applied: false,
                preview: {
                    action: "delete",
                    achievement_event: {
                        id: EVENT_ID,
                        name: "Spooky Season",
                    },
                    effect: expect.any(String),
                },
            });
            expect(achievementsAdmin.deleteEvent).not.toHaveBeenCalled();

            const applied = await tools
                .get("manage_achievement_event")!
                .handler({
                    action: "delete",
                    id: EVENT_ID,
                    confirm: true,
                });
            expect(achievementsAdmin.deleteEvent).toHaveBeenCalledWith(
                EVENT_ID,
            );
            expect(applied.structuredContent).toEqual({
                deleted: true,
                achievement_event_id: EVENT_ID,
            });
        });

        it("rejects an achievement event delete without id before looking it up", async () => {
            const result = await register(service.tools(), editor)
                .get("manage_achievement_event")!
                .handler({ action: "delete" });
            expect(result.isError).toBe(true);
            expect(text(result)).toContain(
                'id is required for action "delete".',
            );
            expect(achievementsAdmin.findEventOrFail).not.toHaveBeenCalled();
        });

        it("creates achievement events through their DTO", async () => {
            achievementsAdmin.createEvent.mockResolvedValue({ id: EVENT_ID });
            await register(service.tools(), editor)
                .get("manage_achievement_event")!
                .handler({
                    action: "create",
                    slug: "spooky-season",
                    name: "Spooky Season",
                    description: "Horror month.",
                    starts_at: "2026-10-01T00:00:00.000Z",
                    ends_at: "2026-10-31T00:00:00.000Z",
                });
            expect(achievementsAdmin.createEvent).toHaveBeenCalledWith(
                expect.any(CreateAchievementEventDto),
            );
        });

        it("hides code generation from editors and returns generated codes to admins", async () => {
            codes.create.mockResolvedValue({
                code: "ABCD-1234",
                expiresAt: new Date("2026-12-31T00:00:00.000Z"),
            });
            expect([...register(service.tools(), editor).keys()]).not.toContain(
                "generate_achievement_codes",
            );

            const result = await register(service.tools(), admin)
                .get("generate_achievement_codes")!
                .handler({
                    achievement_id: DEFINITION_ID,
                    expires_at: "2026-12-31T00:00:00.000Z",
                });
            expect(codes.create).toHaveBeenCalledWith(
                "admin",
                expect.any(CreateAchievementCodeRequestDto),
            );
            expect(result.structuredContent).toMatchObject({
                code: "ABCD-1234",
            });
        });
    });

    describe("awards and recap administration", () => {
        it("creates an awards event and upserts a category through their DTOs", async () => {
            const tools = register(service.tools(), admin);

            await tools.get("create_awards_event")!.handler({
                year: 2026,
                voting_start_date: "2026-12-01T00:00:00.000Z",
                voting_end_date: "2026-12-20T00:00:00.000Z",
                results_date: "2026-12-31T00:00:00.000Z",
            });
            expect(awardsAdmin.createAwardsEvent).toHaveBeenCalledWith(
                expect.any(CreateUpdateAwardsEventDto),
            );
            expect(
                awardsAdmin.createAwardsEvent.mock.calls[0][0],
            ).toMatchObject({
                year: 2026,
                votingStartDate: expect.any(Date),
                resultsDate: expect.any(Date),
            });

            await tools.get("upsert_awards_category")!.handler({
                year: 2026,
                name: "Game of the Year",
                description: "The big one.",
                order: 1,
                translations: [
                    {
                        locale: "pt-BR",
                        name: "Jogo do Ano",
                        description: "O grande prêmio.",
                    },
                ],
            });
            expect(
                awardsAdmin.createOrUpdateAwardsCategory,
            ).toHaveBeenCalledWith(expect.any(CreateUpdateAwardsCategoryDto));
        });

        it("previews the suggestion removal and applies only with confirm", async () => {
            const tools = register(service.tools(), admin);
            const input = { category_id: 7, game_id: 620 };

            const previewed = await tools
                .get("remove_awards_category_suggestion")!
                .handler(input);
            expect(previewed.structuredContent).toMatchObject({
                applied: false,
                preview: { category_id: 7, game_id: 620 },
            });
            expect(awardsAdmin.removeCategorySuggestion).not.toHaveBeenCalled();

            await tools
                .get("remove_awards_category_suggestion")!
                .handler({ ...input, confirm: true });
            expect(awardsAdmin.removeCategorySuggestion).toHaveBeenCalledWith(
                expect.any(AddCategorySuggestionDto),
            );
        });

        it("adds suggestions and sets the recap edition window", async () => {
            recap.setRecapEdition.mockResolvedValue({
                year: 2026,
                opensAt: new Date("2026-11-15T00:00:00.000Z"),
                closesAt: new Date("2026-12-31T23:59:59.999Z"),
            });
            const tools = register(service.tools(), admin);

            await tools.get("add_awards_category_suggestion")!.handler({
                category_id: 7,
                game_id: 620,
            });
            expect(awardsAdmin.addCategorySuggestion).toHaveBeenCalledWith(
                expect.any(AddCategorySuggestionDto),
            );

            const result = await tools.get("set_recap_edition")!.handler({
                year: 2026,
                opens_at: "2026-11-15T00:00:00.000Z",
            });
            expect(recap.setRecapEdition).toHaveBeenCalledWith(
                2026,
                expect.any(Date),
            );
            expect(result.structuredContent).toMatchObject({ year: 2026 });
        });
    });

    describe("external game mappings", () => {
        const mapping = {
            source_id: "620",
            category: "Steam",
            game_id: 2,
        };

        it("refuses when an IGDB mapping already exists", async () => {
            externalGame.findAll.mockResolvedValue([
                [{ gameId: 1, origin: "igdb", game: { name: "Old Game" } }],
                1,
            ]);
            externalGame.submit.mockRejectedValue(
                new ConflictException(
                    "An IGDB mapping already exists for this source ID and category.",
                ),
            );

            const result = await register(service.tools(), admin)
                .get("submit_external_game_mapping")!
                .handler(mapping);
            expect(result.isError).toBe(true);
            expect(text(result)).toContain("IGDB mapping already exists");
            expect(externalGame.submit).toHaveBeenCalledTimes(1);
        });

        it("previews the current game when replacing a curated mapping to another game", async () => {
            externalGame.findAll.mockResolvedValue([
                [
                    {
                        gameId: 1,
                        origin: "curated",
                        game: { name: "Old Game" },
                    },
                ],
                1,
            ]);

            const result = await register(service.tools(), admin)
                .get("submit_external_game_mapping")!
                .handler(mapping);
            expect(externalGame.submit).not.toHaveBeenCalled();
            expect(result.structuredContent).toMatchObject({
                applied: false,
                preview: {
                    source_id: "620",
                    category: "Steam",
                    current_game: { id: 1, name: "Old Game" },
                    requested_game_id: 2,
                },
            });
        });

        it("applies the replacement with confirm", async () => {
            externalGame.findAll.mockResolvedValue([
                [
                    {
                        gameId: 1,
                        origin: "agent",
                        game: { name: "Old Game" },
                    },
                ],
                1,
            ]);

            const result = await register(service.tools(), admin)
                .get("submit_external_game_mapping")!
                .handler({ ...mapping, confirm: true });
            expect(externalGame.submit).toHaveBeenCalledWith(
                expect.any(SubmitExternalGameDto),
            );
            expect(externalGame.submit.mock.calls[0][0]).toMatchObject({
                sourceId: "620",
                gameId: 2,
                category: 1,
                sourceUrl: "https://store.steampowered.com/app/620",
            });
            expect(result.structuredContent).toEqual({
                applied: true,
                source_id: "620",
                category: "Steam",
                game_id: 2,
            });
        });

        it("creates a mapping without confirm when there is no conflict", async () => {
            externalGame.findAll.mockResolvedValue([[], 0]);

            const result = await register(service.tools(), admin)
                .get("submit_external_game_mapping")!
                .handler(mapping);
            expect(externalGame.submit).toHaveBeenCalledWith(
                expect.any(SubmitExternalGameDto),
            );
            expect(result.structuredContent).toMatchObject({ applied: true });
        });

        it("accepts the AmazonAdg category without inventing a store URL", async () => {
            externalGame.findAll.mockResolvedValue([[], 0]);

            const result = await register(service.tools(), admin)
                .get("submit_external_game_mapping")!
                .handler({
                    source_id: "amzn1.adg.product.a",
                    category: "AmazonAdg",
                    game_id: 2,
                    source_url: "https://example.test/amazon-game",
                });
            expect(externalGame.submit.mock.calls[0][0]).toMatchObject({
                sourceId: "amzn1.adg.product.a",
                gameId: 2,
                category: EGameExternalGameCategory.AmazonAdg,
                sourceUrl: "https://example.test/amazon-game",
            });
            expect(result.structuredContent).toMatchObject({
                applied: true,
                category: "AmazonAdg",
            });
        });

        it("queues the Epic fill once and reports an existing run", async () => {
            const getState = jest.fn(async () => "active");
            queue.getJob.mockResolvedValue({
                id: "epic-namespace-fill",
                getState,
            });
            const tools = register(service.tools(), admin);

            const running = await tools
                .get("start_epic_namespace_fill")!
                .handler({});
            expect(queue.add).not.toHaveBeenCalled();
            expect(running.structuredContent).toEqual({
                queued: false,
                already_in_progress: true,
                job_id: "epic-namespace-fill",
                state: "active",
            });

            queue.getJob.mockResolvedValue(undefined);
            queue.add.mockResolvedValue({
                id: "epic-namespace-fill",
                getState: jest.fn(async () => "waiting"),
            });
            const queued = await tools
                .get("start_epic_namespace_fill")!
                .handler({});
            expect(queue.add).toHaveBeenCalledTimes(1);
            expect(queue.add).toHaveBeenCalledWith(
                "epic-namespace-fill",
                {},
                {
                    jobId: "epic-namespace-fill",
                    attempts: 3,
                    backoff: { type: "exponential", delay: 60_000 },
                    removeOnComplete: true,
                    removeOnFail: true,
                },
            );
            expect(queued.structuredContent).toMatchObject({
                queued: true,
                job_id: "epic-namespace-fill",
            });
        });
    });
});
