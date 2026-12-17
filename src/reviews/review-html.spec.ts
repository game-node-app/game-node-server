import { sanitizeReviewHtml } from "./review-html";

const id = "0dcbbe94-0c59-428d-95ae-fcd0d153ba74";

describe("sanitizeReviewHtml", () => {
    test("keeps the editor allowlist and strips dangerous markup", () => {
        const content =
            '<p>Hello <strong>world</strong></p><script>alert(1)</script><style>body{color:red}</style><iframe src="https://evil.test"></iframe><img src="x" onerror="alert(1)"><svg><script>x</script></svg>';
        const sanitized = sanitizeReviewHtml(content);

        expect(sanitized).toBe("<p>Hello <strong>world</strong></p>");
    });

    test("sanitizes link schemes and attributes", () => {
        const content =
            '<p><a href="javascript:alert(1)" onclick="evil()">bad</a><a href="https://example.com" title="ok" onmouseover="evil()">ok</a></p>';
        const sanitized = sanitizeReviewHtml(content);

        expect(sanitized).toBe(
            '<p><a>bad</a><a href="https://example.com" title="ok">ok</a></p>',
        );
    });

    test("preserves canonical capture markers and strips other div attributes", () => {
        const marker = `<div data-review-captures="${id}"></div>`;
        const content = `<p>Before</p>${marker}<div onclick="evil()">plain</div>`;
        const sanitized = sanitizeReviewHtml(content);

        expect(sanitized).toBe(`<p>Before</p>${marker}<div>plain</div>`);
    });

    test("preserves null and undefined", () => {
        expect(sanitizeReviewHtml(null)).toBeNull();
        expect(sanitizeReviewHtml(undefined)).toBeUndefined();
    });
});
