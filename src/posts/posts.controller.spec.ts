import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { PostsController } from "./posts.controller";
import { PostsService } from "./posts.service";
import { AuthService } from "../auth/auth.service";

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
            .attach("file", Buffer.from("img"), {
                filename,
                contentType,
            });

        expect(response.status).toBe(201);
        expect(uploadPostImage).toHaveBeenCalledTimes(1);
    });
});
