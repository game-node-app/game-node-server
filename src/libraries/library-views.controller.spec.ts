import { ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { AuthService } from "../auth/auth.service";
import { LibrariesController } from "./libraries.controller";
import { LibrariesModule } from "./libraries.module";
import { LibrariesService } from "./libraries.service";
import { LibraryViewsController } from "./library-views.controller";
import { LibraryViewsService } from "./library-views.service";
import type { INestApplication } from "@nestjs/common";

describe("LibraryViewsController", () => {
    let app: INestApplication;
    let views: {
        findAllByUserId: jest.Mock;
        create: jest.Mock;
        update: jest.Mock;
        delete: jest.Mock;
        saveOrder: jest.Mock;
    };
    let libraries: {
        findOneById: jest.Mock;
        findOneByIdWithPermissions: jest.Mock;
    };
    let getSession: jest.Mock;

    beforeEach(async () => {
        views = {
            findAllByUserId: jest.fn(async () => []),
            create: jest.fn(async (_userId, dto) => ({ id: "view", ...dto })),
            update: jest.fn(async (_userId, viewId, dto) => ({
                id: viewId,
                ...dto,
            })),
            delete: jest.fn(async () => undefined),
            saveOrder: jest.fn(async () => undefined),
        };
        libraries = {
            findOneById: jest.fn(),
            findOneByIdWithPermissions: jest.fn(),
        };
        getSession = jest.fn(async () => ({
            user: { id: "user", role: "user" },
        }));

        const module = await Test.createTestingModule({
            // Same order as LibrariesModule, so GET /libraries/views is not
            // captured by LibrariesController's GET /libraries/:id.
            controllers: [LibraryViewsController, LibrariesController],
            providers: [
                { provide: AuthService, useValue: { getSession } },
                { provide: LibraryViewsService, useValue: views },
                { provide: LibrariesService, useValue: libraries },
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
        await app.close();
    });

    it("registers the views controller before the libraries controller", () => {
        const controllers = Reflect.getMetadata(
            "controllers",
            LibrariesModule,
        ) as unknown[];

        expect(controllers.indexOf(LibraryViewsController)).toBeLessThan(
            controllers.indexOf(LibrariesController),
        );
    });

    it("lists the session user's views without hitting GET /libraries/:id", async () => {
        const response = await request(app.getHttpServer())
            .get("/libraries/views")
            .expect(200);

        expect(response.body).toEqual([]);
        expect(views.findAllByUserId).toHaveBeenCalledWith("user");
        expect(libraries.findOneByIdWithPermissions).not.toHaveBeenCalled();
    });

    it("returns 401 for an anonymous caller", async () => {
        getSession.mockResolvedValue(null);

        await request(app.getHttpServer()).get("/libraries/views").expect(401);

        expect(views.findAllByUserId).not.toHaveBeenCalled();
    });

    it("creates a view with the exact name and query", async () => {
        const name = "PC · 10 h ou mais";
        const query = "platforms=6&playtimeMinSeconds=36000&layout=table";

        await request(app.getHttpServer())
            .post("/libraries/views")
            .send({ name, query, showInSidebar: true, isDefault: true })
            .expect(201);

        expect(views.create).toHaveBeenCalledWith(
            "user",
            expect.objectContaining({
                name,
                query,
                showInSidebar: true,
                isDefault: true,
            }),
        );
    });

    it("accepts 80-character names and 2,048-character queries", async () => {
        const name = "a".repeat(80);
        const query = "q=" + "b".repeat(2046);

        await request(app.getHttpServer())
            .post("/libraries/views")
            .send({ name, query })
            .expect(201);

        expect(views.create).toHaveBeenCalledWith(
            "user",
            expect.objectContaining({ name, query }),
        );
    });

    it.each([
        ["an empty name", { name: "", query: "" }],
        ["an 81-character name", { name: "a".repeat(81), query: "" }],
        ["a missing query", { name: "View" }],
        [
            "a 2,049-character query",
            { name: "View", query: "q=" + "b".repeat(2047) },
        ],
    ])("rejects %s with 400 and stores nothing", async (_case, body) => {
        await request(app.getHttpServer())
            .post("/libraries/views")
            .send(body)
            .expect(400);

        expect(views.create).not.toHaveBeenCalled();
    });

    it("updates only the sent fields", async () => {
        const response = await request(app.getHttpServer())
            .patch("/libraries/views/view-id")
            .send({ name: "Renamed" })
            .expect(200);

        expect(response.body).toMatchObject({ name: "Renamed" });
        expect(views.update).toHaveBeenCalledWith(
            "user",
            "view-id",
            expect.objectContaining({ name: "Renamed" }),
        );
        const dto = views.update.mock.calls[0][2];
        expect(dto.query).toBeUndefined();
        expect(dto.showInSidebar).toBeUndefined();
        expect(dto.isDefault).toBeUndefined();
    });

    it.each([
        ["an 81-character name", { name: "a".repeat(81) }],
        ["a 2,049-character query", { query: "q=" + "b".repeat(2047) }],
    ])("rejects an update with %s and stores nothing", async (_case, body) => {
        await request(app.getHttpServer())
            .patch("/libraries/views/view-id")
            .send(body)
            .expect(400);

        expect(views.update).not.toHaveBeenCalled();
    });

    it("saves the full order on PUT /libraries/views/order", async () => {
        const viewIds = [randomUUID(), randomUUID(), randomUUID()];

        await request(app.getHttpServer())
            .put("/libraries/views/order")
            .send({ viewIds })
            .expect(204);

        expect(views.saveOrder).toHaveBeenCalledWith("user", { viewIds });
    });

    it("rejects an order with more than 50 ids", async () => {
        const viewIds = Array.from({ length: 51 }, () => randomUUID());

        await request(app.getHttpServer())
            .put("/libraries/views/order")
            .send({ viewIds })
            .expect(400);

        expect(views.saveOrder).not.toHaveBeenCalled();
    });

    it("deletes the session user's view with 204", async () => {
        await request(app.getHttpServer())
            .delete("/libraries/views/view-id")
            .expect(204);

        expect(views.delete).toHaveBeenCalledWith("user", "view-id");
    });
});
