import sanitizeHtml from "sanitize-html";

/**
 * Server-side sanitizer for review HTML. Matches the tags allowed by the
 * read-only rich text renderer (Tiptap StarterKit) and keeps only the canonical
 * capture marker `div[data-review-captures]`.
 */
const REVIEW_ALLOWED_TAGS = [
    "p",
    "br",
    "strong",
    "b",
    "em",
    "i",
    "s",
    "del",
    "strike",
    "u",
    "code",
    "pre",
    "blockquote",
    "ul",
    "ol",
    "li",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "hr",
    "a",
    "div",
];

const REVIEW_SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
    allowedTags: REVIEW_ALLOWED_TAGS,
    allowedAttributes: {
        a: ["href", "title"],
        div: ["data-review-captures"],
    },
    allowedSchemes: ["http", "https", "mailto"],
    allowProtocolRelative: false,
    nonTextTags: [
        "script",
        "style",
        "textarea",
        "option",
        "noscript",
        "template",
        "iframe",
        "object",
        "embed",
        "svg",
        "math",
    ],
};

export function sanitizeReviewHtml(
    content: string | null | undefined,
): string | null | undefined {
    if (content == null) return content;
    return sanitizeHtml(content, REVIEW_SANITIZE_OPTIONS);
}
