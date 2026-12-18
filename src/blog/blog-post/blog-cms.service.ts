import { HttpService } from "@nestjs/axios";
import {
    BadRequestException,
    Injectable,
    ServiceUnavailableException,
} from "@nestjs/common";
import { minutes } from "@nestjs/throttler";
import { Cacheable } from "../../utils/cacheable";
import type { CmsArticle, CmsTranslation } from "./blog-selection";

type Translation = CmsTranslation & { article_id: string };
type Article = Omit<CmsArticle, "translations" | "tags">;
export type CmsTag = { id: string; name: string };
export type CmsFile = {
    id: string;
    title: string | null;
    type: string | null;
    description: string | null;
};
export type BlogCollection =
    | "blog_articles"
    | "blog_translations"
    | "blog_article_tags"
    | "blog_tags";
type Item = Record<string, unknown>;

type DirectusError = {
    response?: {
        status?: number;
        data?: {
            errors?: { message?: string; extensions?: { reason?: string } }[];
        };
    };
};

// blog-validation reports refused writes as INVALID_PAYLOAD (400); the reason is what the editor must see.
function cmsError(error: unknown) {
    const cms = (error as DirectusError).response;
    const detail = cms?.data?.errors?.[0];
    const reason = detail?.extensions?.reason ?? detail?.message;
    if (cms?.status === 400 && reason) return new BadRequestException(reason);
    return new ServiceUnavailableException("Blog CMS is unavailable");
}

@Injectable()
export class BlogCmsService {
    constructor(private readonly http: HttpService) {}

    private config(token: string | undefined) {
        const base = process.env.BLOG_CMS_URL;
        if (!base || !token)
            throw new ServiceUnavailableException("Blog CMS is not configured");
        return { base: base.replace(/\/$/, ""), token };
    }

    private async list<T>(
        path: string,
        token: string | undefined,
    ): Promise<T[]> {
        const { base, token: auth } = this.config(token);
        const result: T[] = [];
        try {
            while (true) {
                const response = await this.http.axiosRef.get<{ data: T[] }>(
                    `${base}${path}`,
                    {
                        headers: { Authorization: `Bearer ${auth}` },
                        params: {
                            limit: 100,
                            offset: result.length,
                            sort: "id",
                        },
                        timeout: 5000,
                        maxRedirects: 0,
                    },
                );
                if (!Array.isArray(response.data.data))
                    throw new Error("Invalid CMS response");
                result.push(...response.data.data);
                if (response.data.data.length < 100) return result;
            }
        } catch {
            throw new ServiceUnavailableException("Blog CMS is unavailable");
        }
    }

    private all<T>(collection: string, preview: boolean): Promise<T[]> {
        return this.list<T>(
            `/items/${collection}`,
            preview
                ? process.env.BLOG_CMS_PREVIEW_TOKEN
                : process.env.BLOG_CMS_DELIVERY_TOKEN,
        );
    }

    articles(preview = false): Promise<CmsArticle[]> {
        // Previews must show drafts as soon as they are saved, so only published content is cached.
        return preview ? this.load(true) : this.published();
    }

    // Each miss is four paginated Directus calls (130–550 ms); new posts appear within the TTL.
    @Cacheable(BlogCmsService.name, minutes(10))
    private published(): Promise<CmsArticle[]> {
        return this.load(false);
    }

    private async load(preview: boolean): Promise<CmsArticle[]> {
        const [articles, translations, tags, links] = await Promise.all([
            this.all<Article>("blog_articles", preview),
            this.all<Translation>("blog_translations", preview),
            this.all<CmsTag>("blog_tags", preview),
            this.all<{ article_id: string; tag_id: string }>(
                "blog_article_tags",
                preview,
            ),
        ]);
        const tagsById = new Map(tags.map((tag) => [tag.id, tag]));
        return articles.map((article) => ({
            ...article,
            translations: translations.filter(
                (translation) => translation.article_id === article.id,
            ),
            tags: links
                .filter((link) => link.article_id === article.id)
                .flatMap((link) =>
                    tagsById.has(link.tag_id)
                        ? [tagsById.get(link.tag_id)!]
                        : [],
                ),
        }));
    }

    /** Staff reads use the preview token, so they include drafts. */
    async editorialArticles(
        filter: { status?: string; tag?: string } = {},
    ): Promise<CmsArticle[]> {
        const articles = await this.load(true);
        return articles.filter(
            (article) =>
                (!filter.status ||
                    article.translations.some(
                        (item) => item.status === filter.status,
                    )) &&
                (!filter.tag ||
                    article.tags.some((item) => item.id === filter.tag)),
        );
    }

    async editorialArticle(id: string): Promise<CmsArticle | undefined> {
        return (await this.load(true)).find((article) => article.id === id);
    }

    editorialTags(): Promise<CmsTag[]> {
        return this.all<CmsTag>("blog_tags", true);
    }

    async imageFiles(): Promise<CmsFile[]> {
        const files = await this.list<CmsFile>(
            "/files",
            process.env.BLOG_CMS_PREVIEW_TOKEN,
        );
        return files.filter((file) => file.type?.startsWith("image/"));
    }

    /** Junction ids, needed to remove individual tag links. */
    articleTagLinks(
        articleId: string,
    ): Promise<{ id: number; tag_id: string }[]> {
        return this.list(
            `/items/blog_article_tags?filter[article_id][_eq]=${encodeURIComponent(articleId)}`,
            process.env.BLOG_CMS_EDITOR_TOKEN,
        );
    }

    private async write<T>(
        method: "POST" | "PATCH" | "DELETE",
        path: string,
        data?: unknown,
    ): Promise<T> {
        const { base, token } = this.config(process.env.BLOG_CMS_EDITOR_TOKEN);
        try {
            const response = await this.http.axiosRef.request<{ data?: T }>({
                method,
                url: base + path,
                data,
                headers: { Authorization: `Bearer ${token}` },
                timeout: 5000,
                maxRedirects: 0,
            });
            return response.data?.data as T;
        } catch (error) {
            throw cmsError(error);
        }
    }

    createItem<T = Item>(collection: BlogCollection, item: Item): Promise<T> {
        return this.write<T>("POST", `/items/${collection}`, item);
    }

    updateItem<T = Item>(
        collection: BlogCollection,
        id: string | number,
        patch: Item,
    ): Promise<T> {
        return this.write<T>(
            "PATCH",
            `/items/${collection}/${encodeURIComponent(id)}`,
            patch,
        );
    }

    deleteItem(collection: BlogCollection, id: string | number): Promise<void> {
        return this.write<void>(
            "DELETE",
            `/items/${collection}/${encodeURIComponent(id)}`,
        );
    }

    uploadFile(
        data: Buffer,
        filename: string,
        type: string,
        title: string,
        description: string,
    ): Promise<{ id: string }> {
        const form = new FormData();
        form.append(
            "file",
            new Blob([new Uint8Array(data)], { type }),
            filename,
        );
        form.append("title", title);
        form.append("description", description);
        return this.write<{ id: string }>("POST", "/files", form);
    }
}
