import sanitizeHtml from "sanitize-html";
import { USER_HTML_SANITIZE_OPTIONS } from "../utils/sanitize-user-html";

/**
 * Server-side sanitizer for review HTML: the user rich text rules plus the
 * canonical capture marker `div[data-review-captures]`.
 */
const REVIEW_SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
    ...USER_HTML_SANITIZE_OPTIONS,
    allowedTags: [...USER_HTML_SANITIZE_OPTIONS.allowedTags, "div"],
    allowedAttributes: {
        ...USER_HTML_SANITIZE_OPTIONS.allowedAttributes,
        div: ["data-review-captures"],
    },
};

export function sanitizeReviewHtml(
    content: string | null | undefined,
): string | null | undefined {
    if (content == null) return content;
    return sanitizeHtml(content, REVIEW_SANITIZE_OPTIONS);
}
