/**
 * Cloudflare Workers AI model ids. Kept out of workers-ai.ts so specs can import them
 * without pulling the HTTP client (and without jest.requireActual, which Bun lacks).
 */
export const DETECT_MODEL = "@cf/meta/llama-3.1-8b-instruct-fp8-fast";
export const TRANSLATE_MODEL = "@cf/google/gemma-4-26b-a4b-it";
