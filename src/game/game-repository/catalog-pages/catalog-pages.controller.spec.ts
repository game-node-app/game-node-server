import { NotFoundException, ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { GameCatalogPagesController } from "./catalog-pages.controller";
import { GameCatalogPagesService } from "./catalog-pages.service";
import type { INestApplication } from "@nestjs/common";

describe("GameCatalogPagesController", () => {
    let app: INestApplication;
    const findCompanyDetails = jest.fn();
    const findCompanyGames = jest.fn();
    const findFranchiseDetails = jest.fn();
    const findFranchiseGames = jest.fn();
    const games = [{ id: 10, name: "Game" }];

    beforeEach(async () => {
        jest.clearAllMocks();
        findCompanyDetails.mockResolvedValue({ id: 70, name: "Nintendo" });
        findCompanyGames.mockResolvedValue([games, 1]);
        findFranchiseDetails.mockResolvedValue({ id: 5, name: "Mario" });
        findFranchiseGames.mockResolvedValue([games, 1]);

        const module = await Test.createTestingModule({
            controllers: [GameCatalogPagesController],
            providers: [
                {
                    provide: GameCatalogPagesService,
                    useValue: {
                        findCompanyDetails,
                        findCompanyGames,
                        findFranchiseDetails,
                        findFranchiseGames,
                    },
                },
            ],
        }).compile();

        app = module.createNestApplication();
        // Mirrors main.ts.
        app.useGlobalPipes(
            new ValidationPipe({
                transform: true,
                transformOptions: { enableImplicitConversion: true },
            }),
        );
        await app.init();
    });

    afterEach(async () => {
        await app?.close();
    });

    const get = (url: string) => request(app.getHttpServer()).get(url);

    it.each(["abc", "0", "-1", "1.5"])(
        "rejects the malformed id %s before the service",
        async (id) => {
            await get(`/game/companies/${id}`).expect(400);
            await get(`/game/companies/${id}/games`).expect(400);
            await get(`/game/franchises/${id}`).expect(400);
            await get(`/game/franchises/${id}/games`).expect(400);
            expect(findCompanyDetails).not.toHaveBeenCalled();
            expect(findCompanyGames).not.toHaveBeenCalled();
            expect(findFranchiseDetails).not.toHaveBeenCalled();
            expect(findFranchiseGames).not.toHaveBeenCalled();
        },
    );

    it("returns the company details", async () => {
        const response = await get("/game/companies/70").expect(200);
        expect(response.body).toEqual({ id: 70, name: "Nintendo" });
        expect(response.headers["cache-control"]).toBe(
            "public, max-age=300, stale-while-revalidate=3600",
        );
        expect(findCompanyDetails).toHaveBeenCalledWith(70);
    });

    it("defaults the role to any and keeps the request page bounds", async () => {
        await get("/game/companies/70/games").expect(200);
        expect(findCompanyGames).toHaveBeenCalledWith(70, "any", 0, 20);

        await get("/game/companies/70/games?role=developer&offset=40").expect(
            200,
        );
        expect(findCompanyGames).toHaveBeenLastCalledWith(
            70,
            "developer",
            40,
            20,
        );
    });

    it("rejects an unknown role before the service", async () => {
        await get("/game/companies/70/games?role=porting").expect(400);
        expect(findCompanyGames).not.toHaveBeenCalled();
    });

    it("rejects an offset above the maximum before the service", async () => {
        await get("/game/companies/70/games?offset=20000").expect(400);
        expect(findCompanyGames).not.toHaveBeenCalled();
    });

    it("uses the default limit 20 in the pagination metadata", async () => {
        const fifteen = Array.from({ length: 15 }, (_, index) => ({
            id: index + 1,
        }));
        findCompanyGames.mockResolvedValue([fifteen, 15]);

        const response = await get("/game/companies/70/games").expect(200);
        expect(findCompanyGames).toHaveBeenCalledWith(70, "any", 0, 20);
        expect(response.body.data).toHaveLength(15);
        expect(response.body.pagination).toEqual({
            totalItems: 15,
            totalPages: 1,
            hasNextPage: false,
        });
    });

    it("uses the clamped limit 100 in the pagination metadata", async () => {
        const hundred = Array.from({ length: 100 }, (_, index) => ({
            id: index + 1,
        }));
        findCompanyGames.mockResolvedValue([hundred, 400]);

        const response = await get("/game/companies/70/games?limit=500").expect(
            200,
        );
        expect(findCompanyGames).toHaveBeenCalledWith(70, "any", 0, 100);
        expect(response.body.data).toHaveLength(100);
        expect(response.body.pagination).toEqual({
            totalItems: 400,
            totalPages: 4,
            hasNextPage: true,
        });
    });

    it("returns a missing entity as not found", async () => {
        findCompanyDetails.mockRejectedValue(
            new NotFoundException("Company not found."),
        );
        findFranchiseGames.mockRejectedValue(
            new NotFoundException("Franchise not found."),
        );
        const missingCompany = await get("/game/companies/999").expect(404);
        const missingFranchise = await get("/game/franchises/999/games").expect(
            404,
        );
        expect(missingCompany.headers["cache-control"]).toBeUndefined();
        expect(missingFranchise.headers["cache-control"]).toBeUndefined();
    });

    it("returns the franchise details and games in the paginated shape", async () => {
        const details = await get("/game/franchises/5").expect(200);
        expect(details.body).toEqual({ id: 5, name: "Mario" });
        expect(findFranchiseDetails).toHaveBeenCalledWith(5);

        findFranchiseGames.mockResolvedValue([games, 45]);
        const page = await get(
            "/game/franchises/5/games?offset=40&limit=20",
        ).expect(200);
        expect(findFranchiseGames).toHaveBeenCalledWith(5, 40, 20);
        expect(page.body).toEqual({
            data: games,
            pagination: { totalItems: 45, totalPages: 3, hasNextPage: false },
        });
    });
});
