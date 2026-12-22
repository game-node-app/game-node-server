import sanitizeHtml from "sanitize-html";

/** Tags of the read-only rich text renderer (Tiptap StarterKit). */
export const USER_HTML_SANITIZE_OPTIONS = {
    allowedTags: [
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
    ],
    allowedAttributes: { a: ["href", "title"] },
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
} satisfies sanitizeHtml.IOptions;

export function sanitizeUserHtml(content: string): string {
    return sanitizeHtml(content, USER_HTML_SANITIZE_OPTIONS);
}
