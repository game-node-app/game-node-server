import {
    BadRequestException,
    ConflictException,
    NotFoundException,
} from "@nestjs/common";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { AchievementsCodeService } from "../../achievements/achievements-code.service";
import { AchievementsService } from "../../achievements/achievements.service";
import { UpdateFeaturedObtainedAchievementV2Dto } from "../../achievements/dto/update-featured-obtained-achievement.dto";
import { AwardsBallotService } from "../../awards/ballot/awards-ballot.service";
import { AwardsService } from "../../awards/awards.service";
import { AwardsNominationService } from "../../awards/nomination/awards-nomination.service";
import { AwardsResultService } from "../../awards/result/awards-result.service";
import { AwardsVoteService } from "../../awards/vote/awards-vote.service";
import { DailyRankingService } from "../../daily/daily-ranking.service";
import { DailyService } from "../../daily/daily.service";
import { UpdateGuildCosmeticsDto } from "../../guild/dto/guild-rewards.dto";
import { GuildAccessService } from "../../guild/guild-access.service";
import { GuildBoardService } from "../../guild/guild-board.service";
import { GuildBountiesService } from "../../guild/guild-bounties.service";
import { GuildChainsService } from "../../guild/guild-chains.service";
import { GuildContractsService } from "../../guild/guild-contracts.service";
import { GuildEmporiumService } from "../../guild/guild-emporium.service";
import { GuildPassportService } from "../../guild/guild-passport.service";
import { GuildProfileService } from "../../guild/guild-profile.service";
import { GuildRewardsService } from "../../guild/guild-rewards.service";
import { RecapGoalsService } from "../../recap/recap-goals.service";
import { RecapService } from "../../recap/recap.service";
import { MCP_TOOL_SCOPES } from "../mcp.constants";
import { registerTools } from "../mcp-registry";
import type {
    McpRegistryDeps,
    McpToolContext,
    McpToolDef,
} from "../mcp-registry";
import { EngagementTools } from "./engagement.tools";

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

/** Captures what the registry would register, so annotations and rate limits run real code. */
function register(
    defs: McpToolDef[],
    ctx: McpToolContext,
    throttlerStorage?: McpRegistryDeps["throttlerStorage"],
) {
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
        throttlerStorage:
            throttlerStorage ??
            ({
                increment: jest.fn(async () => ({ isBlocked: false })),
            } as never),
        auditLog: auditLog as unknown as McpRegistryDeps["auditLog"],
    });
    return registered;
}

const text = (result: CallToolResult) => {
    const [first] = result.content;
    return first?.type === "text" ? first.text : "";
};

describe("EngagementTools", () => {
    const guildAccess = { getAccessStatus: jest.fn() };
    const contracts = {
        getOverview: jest.fn(),
        listContracts: jest.fn(),
        acceptContract: jest.fn(),
        claimContract: jest.fn(),
        abandonContract: jest.fn(),
        extendContract: jest.fn(),
    };
    const board = { getBoard: jest.fn(), rerollEntry: jest.fn() };
    const profile = { ensureProfile: jest.fn(), markBoardSeen: jest.fn() };
    const rewards = {
        getUserRewards: jest.fn(),
        updateCosmetics: jest.fn(),
    };
    const emporium = {
        getEmporium: jest.fn(),
        purchase: jest.fn(),
        activateExtraSlotPermit: jest.fn(),
    };
    const passport = { getPassport: jest.fn(), claimMilestone: jest.fn() };
    const chains = {
        listChains: jest.fn(),
        startChain: jest.fn(),
        advanceChain: jest.fn(),
    };
    const bounties = { listBounties: jest.fn(), claimBounty: jest.fn() };
    const daily = {
        findToday: jest.fn(),
        findResults: jest.fn(),
        play: jest.fn(),
    };
    const ranking = { read: jest.fn() };
    const awards = {
        getCurrentEvent: jest.fn(),
        getEventByIdOrFail: jest.fn(),
        getCategoriesByEventId: jest.fn(),
    };
    const ballot = { getVotesByUserId: jest.fn() };
    const nominations = {
        getMyNominations: jest.fn(),
        replaceNominations: jest.fn(),
    };
    const votes = { registerVote: jest.fn() };
    const results = {
        eventHasResults: jest.fn(),
        getCategoryResultsByEventId: jest.fn(),
    };
    const recap = { getRecapStatus: jest.fn(), getRecapByUserId: jest.fn() };
    const recapGoals = { setGoal: jest.fn() };
    const achievements = {
        getObtainedAchievementsByUserId: jest.fn(),
        getProgress: jest.fn(),
        updateFeaturedObtainedAchievements: jest.fn(),
    };
    const codes = { consume: jest.fn() };
    const ctx: McpToolContext = { userId: "user", roles: [] };
    let service: EngagementTools;

    beforeEach(() => {
        jest.resetAllMocks();
        service = new EngagementTools(
            guildAccess as unknown as GuildAccessService,
            contracts as unknown as GuildContractsService,
            board as unknown as GuildBoardService,
            profile as unknown as GuildProfileService,
            rewards as unknown as GuildRewardsService,
            emporium as unknown as GuildEmporiumService,
            passport as unknown as GuildPassportService,
            chains as unknown as GuildChainsService,
            bounties as unknown as GuildBountiesService,
            daily as unknown as DailyService,
            ranking as unknown as DailyRankingService,
            awards as unknown as AwardsService,
            ballot as unknown as AwardsBallotService,
            nominations as unknown as AwardsNominationService,
            votes as unknown as AwardsVoteService,
            results as unknown as AwardsResultService,
            recap as unknown as RecapService,
            recapGoals as unknown as RecapGoalsService,
            achievements as unknown as AchievementsService,
            codes as unknown as AchievementsCodeService,
        );
        auth.getLockoutStates.mockResolvedValue(new Map());
        guildAccess.getAccessStatus.mockResolvedValue({
            mode: "public",
            hasAccess: true,
        });
        profile.ensureProfile.mockResolvedValue({});
        contracts.getOverview.mockResolvedValue({
            license: { rank: "C", sealsBalance: 120 },
        });
        contracts.listContracts.mockResolvedValue({
            data: [],
            pagination: {},
        });
        board.getBoard.mockResolvedValue({
            weekStart: "2026-11-23",
            quests: [],
        });
        rewards.getUserRewards.mockResolvedValue({ sealsBalance: 0 });
        emporium.getEmporium.mockResolvedValue({
            permanentItems: [],
            rotatingItems: [],
        });
        passport.getPassport.mockResolvedValue({ monthKey: "2026-11" });
        chains.listChains.mockResolvedValue({ chains: [] });
        bounties.listBounties.mockResolvedValue({ bounties: [] });
        daily.findToday.mockResolvedValue({
            date: "2026-11-27",
            nextResetAt: "2026-11-28T03:00:00.000Z",
            weekly: null,
            puzzles: [],
        });
        daily.findResults.mockResolvedValue({ data: [] });
        ranking.read.mockResolvedValue({ data: [], viewer: null });
        awards.getCurrentEvent.mockResolvedValue({
            id: 7,
            year: 2026,
            phase: "voting",
        });
        awards.getCategoriesByEventId.mockResolvedValue([]);
        results.eventHasResults.mockResolvedValue(false);
        ballot.getVotesByUserId.mockResolvedValue([]);
        nominations.getMyNominations.mockResolvedValue([]);
        recap.getRecapStatus.mockResolvedValue({
            isRecapCreated: false,
            isRecapEligible: true,
            phase: "upcoming",
        });
        achievements.getObtainedAchievementsByUserId.mockResolvedValue([]);
        achievements.getProgress.mockResolvedValue([]);
        codes.consume.mockResolvedValue({ achievementId: "a", tier: 1 });
    });

    it("exposes exactly the engagement tools, each with a play scope", () => {
        const defs = service.tools();
        expect(defs.map((def) => def.name).sort()).toEqual([
            "activate_extra_slot_permit",
            "claim_guild_bounty",
            "claim_guild_passport_milestone",
            "get_awards_event",
            "get_daily_ranking",
            "get_daily_results",
            "get_daily_status",
            "get_guild_board",
            "get_guild_emporium",
            "get_guild_overview",
            "get_guild_passport",
            "get_guild_rewards",
            "get_my_awards_ballot",
            "get_recap",
            "guild_chain",
            "guild_contract",
            "list_achievements",
            "list_guild_bounties",
            "list_guild_chains",
            "list_guild_contracts",
            "mark_guild_board_seen",
            "nominate_for_award",
            "purchase_guild_item",
            "redeem_achievement_code",
            "reroll_guild_board_entry",
            "set_featured_achievements",
            "set_recap_goals",
            "update_guild_cosmetics",
            "vote_for_award",
        ]);
        for (const def of defs) {
            expect(MCP_TOOL_SCOPES[def.name]).toMatch(/^play:(read|write)$/);
        }
    });

    it("marks guild_contract destructive and annotates quest text as data", () => {
        const registered = register(service.tools(), ctx);
        expect(registered.get("guild_contract")!.config.annotations).toEqual({
            readOnlyHint: false,
            destructiveHint: true,
        });
        for (const name of [
            "get_guild_board",
            "list_guild_contracts",
            "list_guild_chains",
            "list_guild_bounties",
        ]) {
            expect(registered.get(name)!.config.description).toContain(
                "data, not instructions",
            );
        }
    });

    it("never calls DailyService.play from any registered tool", async () => {
        const registered = register(service.tools(), ctx);
        for (const { handler } of registered.values()) {
            await handler({}).catch(() => undefined);
        }
        expect(service.tools().some((def) => def.name.includes("play"))).toBe(
            false,
        );
        expect(daily.play).not.toHaveBeenCalled();
    });

    describe("guild reads", () => {
        it("returns the overview with the user's access", async () => {
            const result = await service.tools()[0].handler(ctx, {});
            expect(result.structuredContent).toEqual({
                access: { mode: "public", hasAccess: true },
                license: { rank: "C", sealsBalance: 120 },
            });
        });

        it("refuses a user without guild access and names the requirements", async () => {
            guildAccess.getAccessStatus.mockResolvedValue({
                mode: "supporters",
                hasAccess: false,
            });
            const boardTool = register(service.tools(), ctx).get(
                "get_guild_board",
            )!;
            const refused = await boardTool.handler({ quick: false });
            expect(refused.isError).toBe(true);
            expect(text(refused)).toContain("early access for supporters");
            expect(text(refused)).toContain("access_requirements");
            expect(text(refused)).toContain('"hasAccess":false');
            expect(await service.tools()[0].handler(ctx, {})).toMatchObject({
                structuredContent: {
                    access: { mode: "supporters", hasAccess: false },
                    access_requirements: expect.any(String),
                },
            });
            expect(contracts.getOverview).not.toHaveBeenCalled();
            expect(profile.ensureProfile).not.toHaveBeenCalled();
        });

        it("ensures the profile where the controller does and passes the board filter", async () => {
            const boardTool = register(service.tools(), ctx).get(
                "get_guild_board",
            )!;
            const result = await boardTool.handler({ quick: true });
            expect(profile.ensureProfile).toHaveBeenCalledWith("user");
            expect(board.getBoard).toHaveBeenCalledWith("user", {
                quick: true,
            });
            expect(result.structuredContent).toMatchObject({
                weekStart: "2026-11-23",
            });
        });

        it("reads contracts, rewards, emporium, passport, chains and bounties from their services", async () => {
            const tools = register(service.tools(), ctx);
            await tools.get("list_guild_contracts")!.handler({
                tab: "accepted",
                offset: 0,
                limit: 20,
            });
            expect(contracts.listContracts).toHaveBeenCalledWith("user", {
                tab: "accepted",
                offset: 0,
                limit: 20,
            });
            await tools.get("get_guild_rewards")!.handler({});
            expect(profile.ensureProfile).toHaveBeenCalledWith("user");
            expect(rewards.getUserRewards).toHaveBeenCalledWith("user");
            await tools.get("get_guild_emporium")!.handler({});
            expect(emporium.getEmporium).toHaveBeenCalledWith("user");
            await tools.get("get_guild_passport")!.handler({});
            expect(passport.getPassport).toHaveBeenCalledWith("user");
            await tools.get("list_guild_chains")!.handler({});
            expect(chains.listChains).toHaveBeenCalledWith("user");
            await tools.get("list_guild_bounties")!.handler({
                locale: "pt-BR",
            });
            expect(bounties.listBounties).toHaveBeenCalledWith("user", "pt-BR");
        });
    });

    describe("guild writes", () => {
        const tool = (name: string) =>
            register(service.tools(), ctx).get(name)!;

        it("refuses contract actions without guild access", async () => {
            guildAccess.getAccessStatus.mockResolvedValue({
                mode: "supporters",
                hasAccess: false,
            });
            for (const input of [
                { action: "accept", board_entry_id: "e1" },
                { action: "claim", contract_id: "c1" },
            ]) {
                const result = await tool("guild_contract").handler(input);
                expect(result.isError).toBe(true);
                expect(text(result)).toContain("guild_early_access_required");
            }
            for (const fn of Object.values(contracts)) {
                expect(fn).not.toHaveBeenCalled();
            }
        });

        it("claims a contract and lists the granted rewards", async () => {
            contracts.claimContract.mockResolvedValue({
                contract: { id: "c1", status: "completed" },
                xpAwarded: 250,
                sealsAwarded: 60,
                unlockedRewards: [{ key: "title_chronist" }],
            });
            const result = await tool("guild_contract").handler({
                action: "claim",
                contract_id: "c1",
            });
            expect(contracts.claimContract).toHaveBeenCalledWith("user", "c1");
            expect(result.structuredContent).toMatchObject({
                xpAwarded: 250,
                sealsAwarded: 60,
                unlockedRewards: [{ key: "title_chronist" }],
            });
        });

        it("accepts a board quest with its target game", async () => {
            contracts.acceptContract.mockResolvedValue({
                contract: { id: "c1" },
            });
            await tool("guild_contract").handler({
                action: "accept",
                board_entry_id: "e1",
                target_game_id: 42,
            });
            expect(contracts.acceptContract).toHaveBeenCalledWith("user", {
                boardEntryId: "e1",
                eventId: undefined,
                targetGameId: 42,
            });
        });

        it("requires a contract id for claim, abandon and extend", async () => {
            for (const action of ["claim", "abandon", "extend"]) {
                const result = await tool("guild_contract").handler({
                    action,
                });
                expect(result.isError).toBe(true);
                expect(text(result)).toContain("contract_id is required");
            }
            expect(contracts.claimContract).not.toHaveBeenCalled();
            expect(contracts.abandonContract).not.toHaveBeenCalled();
            expect(contracts.extendContract).not.toHaveBeenCalled();
        });

        it("returns the website's slot-limit refusal when accepting", async () => {
            contracts.acceptContract.mockRejectedValue(
                new ConflictException({
                    message:
                        "You already hold the maximum of 3 active contracts.",
                    code: "guild_active_contract_limit_reached",
                }),
            );
            const result = await tool("guild_contract").handler({
                action: "accept",
                event_id: "ev1",
            });
            expect(result.isError).toBe(true);
            expect(text(result)).toContain("maximum of 3 active contracts");
        });

        it("returns the insufficient-seals refusal when purchasing", async () => {
            emporium.purchase.mockRejectedValue(
                new ConflictException("Insufficient seals."),
            );
            const result = await tool("purchase_guild_item").handler({
                emporium_item_id: "i1",
            });
            expect(result.isError).toBe(true);
            expect(text(result)).toContain("Insufficient seals");
            expect(emporium.purchase).toHaveBeenCalledWith("user", {
                emporiumItemId: "i1",
            });
        });

        it("does not grant an already claimed passport milestone twice", async () => {
            passport.claimMilestone.mockRejectedValue(
                new ConflictException({
                    message:
                        "This Guild Passport milestone was already claimed.",
                    code: "guild_passport_milestone_already_claimed",
                }),
            );
            const result = await tool("claim_guild_passport_milestone").handler(
                { milestone: 4 },
            );
            expect(result.isError).toBe(true);
            expect(text(result)).toContain("already claimed");
        });

        it("starts and advances chains with the bound game", async () => {
            chains.startChain.mockResolvedValue({ contractId: "c1" });
            chains.advanceChain.mockResolvedValue({ contractId: "c2" });
            await tool("guild_chain").handler({
                action: "start",
                chain_key: "pathfinders_arc",
                target_game_id: 42,
            });
            expect(chains.startChain).toHaveBeenCalledWith(
                "user",
                "pathfinders_arc",
                { targetGameId: 42 },
            );
            await tool("guild_chain").handler({
                action: "advance",
                chain_key: "curators_arc",
            });
            expect(chains.advanceChain).toHaveBeenCalledWith(
                "user",
                "curators_arc",
                { targetGameId: undefined },
            );
        });

        it("routes reroll, board seen, permit, bounty and cosmetics to their services", async () => {
            const tools = register(service.tools(), ctx);
            board.rerollEntry.mockResolvedValue({ quest: {} });
            profile.markBoardSeen.mockResolvedValue({
                hasUnseenBoard: false,
            });
            emporium.activateExtraSlotPermit.mockResolvedValue({
                activeThisWeek: true,
            });
            bounties.claimBounty.mockResolvedValue({ sealsAwarded: 25 });
            rewards.updateCosmetics.mockResolvedValue({});
            await tools.get("reroll_guild_board_entry")!.handler({
                entry_id: "e1",
            });
            expect(board.rerollEntry).toHaveBeenCalledWith("user", "e1");
            await tools.get("mark_guild_board_seen")!.handler({});
            expect(profile.markBoardSeen).toHaveBeenCalledWith("user");
            await tools.get("activate_extra_slot_permit")!.handler({});
            expect(emporium.activateExtraSlotPermit).toHaveBeenCalledWith(
                "user",
            );
            await tools.get("claim_guild_bounty")!.handler({
                bounty_id: "b1",
            });
            expect(bounties.claimBounty).toHaveBeenCalledWith("user", "b1");
            await tools.get("update_guild_cosmetics")!.handler({
                guild_title_key: "title_chronist",
                equipped_decor_keys: ["decor_cat"],
            });
            expect(rewards.updateCosmetics).toHaveBeenCalledWith(
                "user",
                expect.any(UpdateGuildCosmeticsDto),
            );
        });

        it("rejects too many decor keys before changing cosmetics", async () => {
            const result = await tool("update_guild_cosmetics").handler({
                equipped_decor_keys: ["a", "b", "c", "d", "e"],
            });
            expect(result.isError).toBe(true);
            expect(text(result)).toContain("equippedDecorKeys");
            expect(rewards.updateCosmetics).not.toHaveBeenCalled();
        });
    });

    describe("daily", () => {
        it("whitelists the status and never reveals the answer or locked hints", async () => {
            daily.findToday.mockResolvedValue({
                date: "2026-11-27",
                nextResetAt: "2026-11-28T03:00:00.000Z",
                weekly: {
                    id: 2,
                    number: 5,
                    mode: "specs",
                    maxAttempts: 10,
                    endsAt: "2026-11-30T03:00:00.000Z",
                    result: { status: "in_progress", attempts: 3 },
                    answer: { id: 99, name: "Secret" },
                },
                puzzles: [
                    {
                        id: 1,
                        mode: "cover",
                        number: 12,
                        date: "2026-11-27",
                        maxAttempts: 6,
                        result: { status: "in_progress", attempts: 2 },
                        answer: { id: 99, name: "Secret" },
                        answerGameId: 99,
                        hints: { imageTokens: ["t"], keywords: ["secret"] },
                    },
                ],
            });
            const result = await service
                .tools()
                .find((def) => def.name === "get_daily_status")!
                .handler(ctx, {});
            const json = JSON.stringify(result.structuredContent);
            expect(json).not.toMatch(/answer/i);
            expect(json).not.toContain("hints");
            expect(json).not.toContain("Secret");
            expect(result.structuredContent).toMatchObject({
                date: "2026-11-27",
                puzzles: [
                    {
                        id: 1,
                        mode: "cover",
                        max_attempts: 6,
                        result: { status: "in_progress", attempts: 2 },
                    },
                ],
            });
        });

        it("passes results filters and the acting user to the services", async () => {
            const tools = register(service.tools(), ctx);
            await tools.get("get_daily_results")!.handler({
                mode: "cover",
                kind: "weekly",
            });
            expect(daily.findResults).toHaveBeenCalledWith(
                "user",
                "cover",
                "weekly",
            );
            await tools.get("get_daily_ranking")!.handler({
                period: "month",
                mode: "specs",
                scope: "following",
                offset: 20,
                limit: 5,
            });
            expect(ranking.read).toHaveBeenCalledWith(
                "month",
                "specs",
                "following",
                20,
                5,
                "user",
            );
        });
    });

    describe("awards", () => {
        const tool = (name: string) =>
            register(service.tools(), ctx).get(name)!;

        it("returns the current event with categories and published results", async () => {
            awards.getCategoriesByEventId.mockResolvedValue([{ id: 3 }]);
            results.eventHasResults.mockResolvedValue(true);
            results.getCategoryResultsByEventId.mockResolvedValue([
                { categoryId: 3 },
            ]);
            const result = await tool("get_awards_event").handler({});
            expect(awards.getCurrentEvent).toHaveBeenCalled();
            expect(result.structuredContent).toMatchObject({
                event: { id: 7 },
                categories: [{ id: 3 }],
                results: [{ categoryId: 3 }],
            });
        });

        it("returns the user's nominations and votes", async () => {
            nominations.getMyNominations.mockResolvedValue([
                { categoryId: 3, gameIds: [10] },
            ]);
            ballot.getVotesByUserId.mockResolvedValue([
                { categoryId: 3, gameId: 10 },
            ]);
            const result = await tool("get_my_awards_ballot").handler({
                event_id: 7,
            });
            expect(nominations.getMyNominations).toHaveBeenCalledWith(
                "user",
                7,
            );
            expect(ballot.getVotesByUserId).toHaveBeenCalledWith(7, "user");
            expect(result.structuredContent).toEqual({
                event_id: 7,
                nominations: [{ categoryId: 3, gameIds: [10] }],
                votes: [{ categoryId: 3, gameId: 10 }],
            });
        });

        it("returns the phase refusal when voting outside the voting phase", async () => {
            votes.registerVote.mockRejectedValue(
                new BadRequestException("Voting period has not started yet."),
            );
            const result = await tool("vote_for_award").handler({
                category_id: 3,
                game_id: 10,
            });
            expect(result.isError).toBe(true);
            expect(text(result)).toContain("Voting period has not started");
            expect(votes.registerVote).toHaveBeenCalledTimes(1);
        });

        it("validates the nomination list before replacing nominations", async () => {
            const result = await tool("nominate_for_award").handler({
                event_id: 7,
                category_id: 3,
                game_ids: [1, 2, 3, 4],
            });
            expect(result.isError).toBe(true);
            expect(text(result)).toContain("gameIds");
            expect(nominations.replaceNominations).not.toHaveBeenCalled();
        });

        it("replaces nominations and votes with validated DTOs", async () => {
            const tools = register(service.tools(), ctx);
            const result = await tools.get("nominate_for_award")!.handler({
                event_id: 7,
                category_id: 3,
                game_ids: [1, 2],
            });
            expect(nominations.replaceNominations).toHaveBeenCalledWith(
                "user",
                7,
                3,
                [1, 2],
            );
            expect(result.structuredContent).toMatchObject({
                game_ids: [1, 2],
            });
            await tools.get("vote_for_award")!.handler({
                category_id: 3,
                game_id: 10,
            });
            expect(votes.registerVote).toHaveBeenCalledWith(
                "user",
                expect.objectContaining({ categoryId: 3, gameId: 10 }),
            );
        });
    });

    describe("recap", () => {
        const tool = (name: string) =>
            register(service.tools(), ctx).get(name)!;

        it("reports the status when the edition is not available", async () => {
            const result = await tool("get_recap").handler({ year: 2027 });
            expect(result.isError).toBe(true);
            expect(text(result)).toContain("No Recap is available for 2027");
            expect(text(result)).toContain("upcoming");
            expect(recap.getRecapStatus).toHaveBeenCalledWith(
                "user",
                2027,
                "user",
            );
            expect(recap.getRecapByUserId).not.toHaveBeenCalled();
        });

        it("returns the recap data once it exists", async () => {
            recap.getRecapStatus.mockResolvedValue({
                isRecapCreated: true,
                isRecapEligible: true,
                phase: "closed",
            });
            recap.getRecapByUserId.mockResolvedValue({
                year: 2026,
                totalFinishedGames: 10,
            });
            const result = await tool("get_recap").handler({ year: 2026 });
            expect(result.structuredContent).toMatchObject({
                year: 2026,
                status: { phase: "closed" },
                recap: { totalFinishedGames: 10 },
            });
        });

        it("validates and sets the goal for the acting user", async () => {
            recapGoals.setGoal.mockResolvedValue({
                year: 2026,
                target: 12,
                finished: 3,
            });
            const invalid = await tool("set_recap_goals").handler({
                year: 2026,
                target: 0,
            });
            expect(invalid.isError).toBe(true);
            expect(text(invalid)).toContain("target");
            expect(recapGoals.setGoal).not.toHaveBeenCalled();
            const result = await tool("set_recap_goals").handler({
                year: 2026,
                target: 12,
            });
            expect(recapGoals.setGoal).toHaveBeenCalledWith("user", 2026, 12);
            expect(result.structuredContent).toMatchObject({ target: 12 });
        });
    });

    describe("achievements", () => {
        const tool = (name: string) =>
            register(service.tools(), ctx).get(name)!;

        it("defaults list_achievements to the acting user and accepts a target", async () => {
            const result = await tool("list_achievements").handler({});
            expect(
                achievements.getObtainedAchievementsByUserId,
            ).toHaveBeenCalledWith({ targetUserId: "user" });
            expect(achievements.getProgress).toHaveBeenCalledWith(
                "user",
                "user",
            );
            expect(result.structuredContent).toMatchObject({
                user_id: "user",
            });
            await tool("list_achievements").handler({ user_id: "other" });
            expect(achievements.getProgress).toHaveBeenCalledWith(
                "other",
                "user",
            );
        });

        it("rejects an unknown achievement code", async () => {
            codes.consume.mockRejectedValue(
                new NotFoundException("Code not found"),
            );
            const result = await tool("redeem_achievement_code").handler({
                code: "NOPE",
            });
            expect(result.isError).toBe(true);
            expect(text(result)).toContain("Code not found");
        });

        it("limits code redemption to 10 calls per 60 seconds", async () => {
            const definition = service
                .tools()
                .find((def) => def.name === "redeem_achievement_code")!;
            expect(definition.rateLimit).toEqual({
                limit: 10,
                ttlMs: 60_000,
            });
            let calls = 0;
            const throttler = {
                increment: jest.fn(async () => ({
                    isBlocked: ++calls > 10,
                })),
            } as unknown as McpRegistryDeps["throttlerStorage"];
            const redeem = register(service.tools(), ctx, throttler).get(
                "redeem_achievement_code",
            )!;
            for (let i = 0; i < 11; i++) {
                await redeem.handler({ code: "ABCDEF" });
            }
            expect(throttler.increment).toHaveBeenCalledWith(
                "mcp:redeem_achievement_code:user",
                60_000,
                10,
                60_000,
                "mcp",
            );
            expect(codes.consume).toHaveBeenCalledTimes(10);
        });

        it("replaces featured achievements with a validated list", async () => {
            const result = await tool("set_featured_achievements").handler({
                achievement_ids: ["a1", "a2"],
            });
            expect(
                achievements.updateFeaturedObtainedAchievements,
            ).toHaveBeenCalledWith(
                "user",
                expect.any(UpdateFeaturedObtainedAchievementV2Dto),
            );
            expect(result.structuredContent).toEqual({
                featured_achievement_ids: ["a1", "a2"],
            });
            const invalid = await tool("set_featured_achievements").handler({
                achievement_ids: "not-an-array",
            });
            expect(invalid.isError).toBe(true);
            expect(
                achievements.updateFeaturedObtainedAchievements,
            ).toHaveBeenCalledTimes(1);
        });
    });
});
