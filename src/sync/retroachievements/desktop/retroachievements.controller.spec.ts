import { UnauthorizedException } from "@nestjs/common";
import type { ExecutionContext, INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { AuthGuard } from "../../../auth/auth.guard";
import { RetroAchievementsController } from "./retroachievements.controller";
import {
    RetroAchievementsService,
    RetryLaterException,
} from "./retroachievements.service";

describe("RetroAchievementsController", () => {
    let app: INestApplication;
    let authenticated = true;
    const service = { getConsoleHashes: jest.fn(), getProgress: jest.fn() };

    beforeAll(async () => {
        const module = await Test.createTestingModule({
            controllers: [RetroAchievementsController],
            providers: [
                { provide: RetroAchievementsService, useValue: service },
            ],
        })
            .overrideGuard(AuthGuard)
            .useValue({
                canActivate(context: ExecutionContext) {
                    if (!authenticated) throw new UnauthorizedException();
                    context.switchToHttp().getRequest().session = {
                        getUserId: () => "user-1",
                    };
                    return true;
                },
            })
            .compile();
        app = module.createNestApplication();
        await app.init();
    });

    beforeEach(() => {
        jest.resetAllMocks();
        authenticated = true;
    });

    afterAll(async () => app.close());

    it("answers 304 while the table is the same", async () => {
        const games = [{ id: 7, title: "Sonic", hashes: ["a".repeat(32)] }];
        service.getConsoleHashes.mockResolvedValue({ games });
        const path = "/retroachievements/consoles/1/hashes";
        const first = await request(app.getHttpServer()).get(path).expect(200);
        expect(first.body).toEqual({ games });
        expect(first.headers.etag).toBeTruthy();
        await request(app.getHttpServer())
            .get(path)
            .set("If-None-Match", first.headers.etag)
            .expect(304);
        service.getConsoleHashes.mockResolvedValue({ games: [] });
        await request(app.getHttpServer())
            .get(path)
            .set("If-None-Match", first.headers.etag)
            .expect(200);
    });

    it("reads the progress of the signed-in user", async () => {
        service.getProgress.mockResolvedValue({ achievements: [] });
        await request(app.getHttpServer())
            .get("/retroachievements/games/7/progress")
            .expect(200);
        expect(service.getProgress).toHaveBeenCalledWith("user-1", 7);
    });

    it("says when to come back", async () => {
        service.getProgress.mockRejectedValue(new RetryLaterException(19_500));
        const response = await request(app.getHttpServer())
            .get("/retroachievements/games/7/progress")
            .expect(429);
        expect(response.headers["retry-after"]).toBe("20");
    });

    it("needs a session and a number", async () => {
        await request(app.getHttpServer())
            .get("/retroachievements/games/x/progress")
            .expect(400);
        authenticated = false;
        await request(app.getHttpServer())
            .get("/retroachievements/consoles/1/hashes")
            .expect(401);
    });
});
