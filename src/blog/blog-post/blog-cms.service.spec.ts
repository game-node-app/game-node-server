import { HttpService } from "@nestjs/axios";
import {
    BadRequestException,
    ServiceUnavailableException,
} from "@nestjs/common";
import { BlogCmsService } from "./blog-cms.service";

const get = jest.fn();
const request = jest.fn();
const service = new BlogCmsService({
    axiosRef: { get, request },
} as unknown as HttpService);

const cmsError = (status: number, reason?: string) => ({
    response: {
        status,
        data: {
            errors: [
                {
                    message: "Invalid payload.",
                    extensions: reason ? { reason } : {},
                },
            ],
        },
    },
});

describe("blog cms", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        process.env.BLOG_CMS_URL = "https://cms.example/";
        process.env.BLOG_CMS_DELIVERY_TOKEN = "delivery-token";
        process.env.BLOG_CMS_PREVIEW_TOKEN = "preview-token";
        delete process.env.BLOG_CMS_EDITOR_TOKEN;
    });
    afterAll(() => {
        for (const key of [
            "BLOG_CMS_URL",
            "BLOG_CMS_DELIVERY_TOKEN",
            "BLOG_CMS_PREVIEW_TOKEN",
            "BLOG_CMS_EDITOR_TOKEN",
        ])
            delete process.env[key];
    });
    it("refuses writes without the editorial token and writes nothing", async () => {
        await expect(
            service.createItem("blog_articles", { profile_user_id: "user" }),
        ).rejects.toBeInstanceOf(ServiceUnavailableException);
        await expect(
            service.uploadFile(
                Buffer.from("png"),
                "cover.png",
                "image/png",
                "Cover",
                "A cover",
            ),
        ).rejects.toThrow("Blog CMS is not configured");
        expect(request).not.toHaveBeenCalled();
    });
    it("turns a Directus validation reason into the error message", async () => {
        process.env.BLOG_CMS_EDITOR_TOKEN = "editor-token";
        request.mockRejectedValue(
            cmsError(400, "An author and cover are required."),
        );
        await expect(
            service.createItem("blog_articles", {}),
        ).rejects.toMatchObject({
            message: "An author and cover are required.",
        });
        await expect(
            service.createItem("blog_articles", {}),
        ).rejects.toBeInstanceOf(BadRequestException);
        request.mockRejectedValueOnce(cmsError(403));
        await expect(
            service.createItem("blog_articles", {}),
        ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });
    it("paginates editorial reads with the preview token", async () => {
        get.mockResolvedValueOnce({
            data: {
                data: Array.from({ length: 100 }, (_, index) => ({
                    id: `tag-${index}`,
                    name: `Tag ${index}`,
                })),
            },
        });
        get.mockResolvedValueOnce({
            data: { data: [{ id: "tag-100", name: "Tag 100" }] },
        });
        const tags = await service.editorialTags();
        expect(tags).toHaveLength(101);
        expect(get.mock.calls.map(([, config]) => config.params)).toEqual([
            { limit: 100, offset: 0, sort: "id" },
            { limit: 100, offset: 100, sort: "id" },
        ]);
        expect(get.mock.calls[0][0]).toBe(
            "https://cms.example/items/blog_tags",
        );
        expect(get.mock.calls[0][1].headers).toEqual({
            Authorization: "Bearer preview-token",
        });
    });
    it("reads drafts and filters them by status and tag", async () => {
        const article = {
            id: "article",
            profile_user_id: "user",
            cover: null,
            game_id: null,
            rating: null,
        };
        const translation = {
            article_id: "article",
            locale: "pt-BR",
            status: "draft",
            title: "Rascunho",
            content: "<p>Texto</p>",
            excerpt: "Resumo",
            cover_alt: "Capa",
            published_at: null,
        };
        const link = { article_id: "article", tag_id: "review" };
        const tag = { id: "review", name: "Review" };
        get.mockImplementation(async (url: string) => {
            if (url.endsWith("/items/blog_articles"))
                return { data: { data: [article] } };
            if (url.endsWith("/items/blog_translations"))
                return { data: { data: [translation] } };
            if (url.endsWith("/items/blog_tags"))
                return { data: { data: [tag] } };
            if (url.endsWith("/items/blog_article_tags"))
                return { data: { data: [link] } };
            throw new Error("Unexpected URL " + url);
        });
        expect(
            await service.editorialArticles({ status: "draft", tag: "review" }),
        ).toEqual([
            {
                ...article,
                translations: [translation],
                tags: [tag],
            },
        ]);
        expect(await service.editorialArticle("article")).toMatchObject({
            id: "article",
            translations: [translation],
        });
        expect(
            await service.editorialArticles({ status: "published" }),
        ).toEqual([]);
        expect(
            get.mock.calls.every(
                ([, config]) =>
                    config.headers.Authorization === "Bearer preview-token",
            ),
        ).toBe(true);
    });
    it("uploads a multipart file with title and description", async () => {
        process.env.BLOG_CMS_EDITOR_TOKEN = "editor-token";
        request.mockResolvedValue({ data: { data: { id: "file-id" } } });
        expect(
            await service.uploadFile(
                Buffer.from("image-bytes"),
                "cover.png",
                "image/png",
                "Cover",
                "A cover",
            ),
        ).toEqual({ id: "file-id" });
        const [config] = request.mock.calls[0];
        expect(config).toMatchObject({
            method: "POST",
            url: "https://cms.example/files",
            timeout: 5000,
            maxRedirects: 0,
            headers: { Authorization: "Bearer editor-token" },
        });
        const form = config.data as FormData;
        expect(form).toBeInstanceOf(FormData);
        expect(form.get("title")).toBe("Cover");
        expect(form.get("description")).toBe("A cover");
        const file = form.get("file") as File;
        expect(file.name).toBe("cover.png");
        expect(file.type).toBe("image/png");
        expect(Buffer.from(await file.arrayBuffer()).toString()).toBe(
            "image-bytes",
        );
    });
    it("reads tag links for one article with the editorial token", async () => {
        process.env.BLOG_CMS_EDITOR_TOKEN = "editor-token";
        get.mockResolvedValue({
            data: {
                data: [{ id: 7, article_id: "article", tag_id: "review" }],
            },
        });
        expect(await service.articleTagLinks("article 1")).toEqual([
            { id: 7, article_id: "article", tag_id: "review" },
        ]);
        expect(get.mock.calls[0][0]).toBe(
            "https://cms.example/items/blog_article_tags?filter[article_id][_eq]=article%201",
        );
        expect(get.mock.calls[0][1].headers).toEqual({
            Authorization: "Bearer editor-token",
        });
    });
    it("sends item writes to the editorial collection endpoints", async () => {
        process.env.BLOG_CMS_EDITOR_TOKEN = "editor-token";
        request.mockResolvedValue({ data: { data: { id: "row-id" } } });
        await service.updateItem("blog_translations", "row-id", {
            title: "Title",
        });
        await service.deleteItem("blog_article_tags", 7);
        expect(
            request.mock.calls.map(([config]) => [
                config.method,
                config.url,
                config.data,
            ]),
        ).toEqual([
            [
                "PATCH",
                "https://cms.example/items/blog_translations/row-id",
                { title: "Title" },
            ],
            [
                "DELETE",
                "https://cms.example/items/blog_article_tags/7",
                undefined,
            ],
        ]);
    });
});
