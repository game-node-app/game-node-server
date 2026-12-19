import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { PostsController } from "./posts.controller";
import { PostsService } from "./posts.service";
import { AuthService } from "../auth/auth.service";

const SAFE_RASTER_FILES: Record<string, Buffer> = {
    "image/jpeg": Buffer.from(
        "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
        "base64",
    ),
    "image/png": Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
        "base64",
    ),
    "image/webp": Buffer.from(
        "UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==",
        "base64",
    ),
    "image/gif": Buffer.from(
        "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
        "base64",
    ),
};

describe("PostsController image upload", () => {
    let app: INestApplication;
    const uploadPostImage = jest.fn(async () => ({ filename: "a.png" }));

    beforeEach(async () => {
        uploadPostImage.mockClear();
        const module = await Test.createTestingModule({
            controllers: [PostsController],
            providers: [
                { provide: PostsService, useValue: { uploadPostImage } },
                {
                    provide: AuthService,
                    useValue: {
                        getSession: async () => ({
                            user: { id: "user-1", role: "user" },
                        }),
                    },
                },
            ],
        }).compile();
        app = module.createNestApplication();
        await app.init();
    });

    afterEach(() => app.close());

    it("stops reading the body at the size limit with 413", async () => {
        const response = await request(app.getHttpServer())
            .post("/posts/repository/image")
            .attach("file", Buffer.alloc(5 * 1024 * 1000 + 1), {
                filename: "a.png",
                contentType: "image/png",
            });

        expect(response.status).toBe(413);
        expect(uploadPostImage).not.toHaveBeenCalled();
    }, 30_000);

    it.each([
        ["image/svg+xml", "a.svg"],
        ["text/html; x=image", "a.html"],
    ])(
        "rejects unsafe declared MIME type %s with 400",
        async (contentType, filename) => {
            const response = await request(app.getHttpServer())
                .post("/posts/repository/image")
                .attach("file", Buffer.from("<svg></svg>"), {
                    filename,
                    contentType,
                });

            expect(response.status).toBe(400);
            expect(uploadPostImage).not.toHaveBeenCalled();
        },
    );

    it.each([
        ["image/jpeg", "a.jpg"],
        ["image/png", "a.png"],
        ["image/webp", "a.webp"],
        ["image/gif", "a.gif"],
    ])("accepts safe raster MIME type %s", async (contentType, filename) => {
        const response = await request(app.getHttpServer())
            .post("/posts/repository/image")
            .attach("file", SAFE_RASTER_FILES[contentType], {
                filename,
                contentType,
            });

        expect(response.status).toBe(201);
        expect(uploadPostImage).toHaveBeenCalledTimes(1);
    });
});
