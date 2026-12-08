import axios, { isAxiosError } from "axios";

const WORKERS_AI_URL = "https://api.cloudflare.com/client/v4/accounts";
const REQUEST_TIMEOUT_MS = 120_000;

export const DETECT_MODEL = "@cf/meta/llama-3.1-8b-instruct-fp8-fast";
export const TRANSLATE_MODEL = "@cf/google/gemma-4-26b-a4b-it";

export type WorkersAiCredentials = {
    accountId: string;
    token: string;
};

type WorkersAiError = {
    code?: number;
    message?: string;
};

type WorkersAiEnvelope<T> = {
    success: boolean;
    result?: T;
    errors?: WorkersAiError[];
};

export type WorkersAiResult = {
    choices: {
        message: { content: string };
        finish_reason?: string | null;
    }[];
    usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
    };
};

function describeErrors(errors: WorkersAiError[] | undefined): string {
    if (!Array.isArray(errors) || errors.length === 0) {
        return "no error details";
    }
    return errors.map(({ code, message }) => `${code}: ${message}`).join("; ");
}

export async function runWorkersAi(
    credentials: WorkersAiCredentials,
    model: string,
    body: object,
): Promise<WorkersAiResult> {
    let envelope: WorkersAiEnvelope<WorkersAiResult>;
    try {
        const response = await axios.post<WorkersAiEnvelope<WorkersAiResult>>(
            `${WORKERS_AI_URL}/${credentials.accountId}/ai/run/${model}`,
            body,
            {
                headers: { Authorization: `Bearer ${credentials.token}` },
                timeout: REQUEST_TIMEOUT_MS,
            },
        );
        envelope = response.data;
    } catch (error) {
        if (isAxiosError<WorkersAiEnvelope<WorkersAiResult>>(error)) {
            const status = error.response?.status ?? "unknown status";
            throw new Error(
                `Workers AI request for ${model} failed: ${status} - ${describeErrors(
                    error.response?.data?.errors,
                )}`,
            );
        }
        throw error;
    }

    if (!envelope.success || !envelope.result) {
        throw new Error(
            `Workers AI request for ${model} failed: ${describeErrors(
                envelope.errors,
            )}`,
        );
    }
    return envelope.result;
}
