import axios from "axios";
import { DETECT_MODEL, TRANSLATE_MODEL, runWorkersAi } from "./workers-ai";

const credentials = { accountId: "account-1", token: "secret-token" };

const successResult = {
    choices: [{ message: { content: "pt-BR" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 12, completion_tokens: 1 },
};

describe("runWorkersAi", () => {
    let post: jest.SpyInstance;

    beforeEach(() => {
        post = jest.spyOn(axios, "post");
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it("posts to the account's model endpoint and returns the result", async () => {
        post.mockResolvedValueOnce({
            data: { success: true, result: successResult, errors: [] },
        } as any);

        await expect(
            runWorkersAi(credentials, DETECT_MODEL, { prompt: "hello" }),
        ).resolves.toEqual(successResult);

        expect(post).toHaveBeenCalledWith(
            `https://api.cloudflare.com/client/v4/accounts/account-1/ai/run/${DETECT_MODEL}`,
            { prompt: "hello" },
            {
                headers: { Authorization: "Bearer secret-token" },
                timeout: 120_000,
            },
        );
    });

    it("throws with the Cloudflare code and message on a capacity error", async () => {
        post.mockRejectedValueOnce({
            isAxiosError: true,
            message: "Request failed with status code 429",
            response: {
                status: 429,
                data: {
                    success: false,
                    errors: [
                        {
                            code: 3040,
                            message: "Capacity temporarily exceeded",
                        },
                    ],
                },
            },
        });

        await expect(
            runWorkersAi(credentials, TRANSLATE_MODEL, {}),
        ).rejects.toThrow("429 - 3040: Capacity temporarily exceeded");
    });

    it("throws with the HTTP status when the model was retired", async () => {
        post.mockRejectedValueOnce({
            isAxiosError: true,
            message: "Request failed with status code 410",
            response: { status: 410, data: { success: false, errors: [] } },
        });

        await expect(
            runWorkersAi(credentials, TRANSLATE_MODEL, {}),
        ).rejects.toThrow(
            `Workers AI request for ${TRANSLATE_MODEL} failed: 410`,
        );
    });

    it("throws when a 2xx response reports success: false", async () => {
        post.mockResolvedValueOnce({
            data: {
                success: false,
                errors: [
                    { code: 3040, message: "Capacity temporarily exceeded" },
                ],
            },
        } as any);

        await expect(
            runWorkersAi(credentials, DETECT_MODEL, {}),
        ).rejects.toThrow("3040: Capacity temporarily exceeded");
    });
});
