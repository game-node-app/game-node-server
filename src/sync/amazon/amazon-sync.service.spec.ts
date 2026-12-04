import axios from "axios";
import { AmazonSyncService } from "./amazon-sync.service";
import { setPlayerProviderBudget } from "../player-provider-budget.service";
import {
    PLAYER_ATTEMPT_TIMEOUT_MS,
    runPlayerSyncAttempt,
} from "../player-sync-attempt";
import { ProviderSyncError } from "../provider-sync.error";
import pageFixture from "./fixtures/entitlements-page.json";

jest.mock("axios");
const post = jest.mocked(axios.post);

const serial = "A1B2C3D4E5F60718293A4B5C6D7E8F90";
const auth = {
    getSession: jest.fn(async () => ({ accessToken: "access", serial })),
};
const service = new AmazonSyncService(auth as any);
const item = (productId: string, title?: string) => ({
    product: { id: productId, ...(title ? { title } : {}) },
});
const body = (entitlements: unknown[], nextToken?: unknown) => ({
    entitlements,
    ...(nextToken !== undefined ? { nextToken } : {}),
});
const response = (data: unknown) => ({ data }) as any;

beforeEach(() => {
    jest.resetAllMocks();
    auth.getSession.mockResolvedValue({ accessToken: "access", serial });
    setPlayerProviderBudget({ run: (_key, work) => work() });
});

it("reads every page, sends the pinned launcher request and deduplicates by product ID", async () => {
    post.mockResolvedValueOnce(
        response(pageFixture.body),
    ).mockResolvedValueOnce(
        response(
            body(
                [
                    item(
                        "amzn1.adg.product.00000000-0000-4000-8000-000000000001",
                        "Replaced title",
                    ),
                    item(
                        "amzn1.adg.product.00000000-0000-4000-8000-000000000003",
                        "Third",
                    ),
                ],
                "",
            ),
        ),
    );

    const entitlements = await service.getLibraryItems("profile-1", "amazon-1");

    expect(entitlements.map(({ productId }) => productId)).toEqual([
        "amzn1.adg.product.00000000-0000-4000-8000-000000000001",
        "amzn1.adg.product.00000000-0000-4000-8000-000000000002",
        "amzn1.adg.product.00000000-0000-4000-8000-000000000003",
    ]);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0][1]).toMatchObject({
        Operation: "GetEntitlements",
        clientId: "Sonic",
        syncPoint: null,
        nextToken: null,
        maxResults: 50,
        productIdFilter: null,
        keyId: "d5dc8b8b-86c8-4fc4-ae93-18c0def5314d",
        hardwareHash:
            "647B8AE4BF4F391DD4DD5B38326EAD72A61AB5372F956C7CCFAEE98E753A965B",
    });
    expect(post.mock.calls[1][1]).toMatchObject({
        nextToken: "<redacted-next-token>",
    });
    expect(post.mock.calls[0][2]).toMatchObject({
        headers: {
            "x-amzn-token": "access",
            "X-Amz-Target":
                "com.amazon.animusdistributionservice.entitlement.AnimusEntitlementsService.GetEntitlements",
            UserAgent: "com.amazon.agslauncher.win/3.0.9202.1",
            "Content-Type": "application/json",
            "Content-Encoding": "amz-1.0",
        },
        timeout: 30000,
        maxRedirects: 0,
        signal: expect.any(AbortSignal),
    });
});

it("returns an empty library from a complete empty response", async () => {
    post.mockResolvedValueOnce(response({ entitlements: [] }));
    expect(await service.getLibraryItems("profile-1", "amazon-1")).toEqual([]);
});

it("keeps one entry per product ID and preserves a title found on a duplicate", async () => {
    post.mockResolvedValueOnce(
        response(body([item("a"), item("b", "Second"), item("a", "First")])),
    );
    expect(await service.getLibraryItems("profile-1", "amazon-1")).toEqual([
        { productId: "a", title: "First" },
        { productId: "b", title: "Second" },
    ]);
});

it.each([
    {},
    { entitlements: null },
    { entitlements: {} },
    body([{}]),
    body([{ product: {} }]),
    body([{ product: { id: 7 } }]),
    body([{ product: { id: "has whitespace" } }]),
    body([{ product: { id: "a", title: 7 } }]),
    body([], 7),
])("rejects a malformed page %#", async (data) => {
    post.mockResolvedValueOnce(response(data));
    await expect(
        service.getLibraryItems("profile-1", "amazon-1"),
    ).rejects.toMatchObject({
        outcome: "incomplete",
    });
});

it("rejects a multi-token continuation cycle", async () => {
    post.mockResolvedValueOnce(response(body([item("a")], "token-a")))
        .mockResolvedValueOnce(response(body([item("b")], "token-b")))
        .mockResolvedValueOnce(response(body([item("c")], "token-a")));
    await expect(
        service.getLibraryItems("profile-1", "amazon-1"),
    ).rejects.toMatchObject({
        outcome: "incomplete",
    });
});

it("rejects a library that needs more than the page cap", async () => {
    let token = 0;
    post.mockImplementation(async () => response(body([], `token-${++token}`)));
    await expect(
        service.getLibraryItems("profile-1", "amazon-1"),
    ).rejects.toMatchObject({
        outcome: "incomplete",
    });
    expect(post).toHaveBeenCalledTimes(200);
});

it("accounts for throttling independently for each Amazon account", async () => {
    const keys: string[] = [];
    setPlayerProviderBudget({
        run: async (key, work) => {
            keys.push(key);
            return work();
        },
    });
    post.mockRejectedValueOnce({
        response: { status: 429, headers: { "retry-after": "4" } },
    }).mockResolvedValueOnce(response(body([])));
    await expect(
        service.getLibraryItems("profile-1", "amazon-1"),
    ).rejects.toMatchObject({
        outcome: "throttled",
        retryAfterMs: 4000,
    });
    expect(await service.getLibraryItems("profile-1", "amazon-2")).toEqual([]);
    expect(keys).toEqual([
        "amazongames:user:amazon-1",
        "amazongames:user:amazon-2",
    ]);
});

it("rejects a response after the attempt deadline", async () => {
    const now = Date.now();
    const clock = jest.spyOn(Date, "now").mockReturnValue(now);
    post.mockImplementationOnce(async () => {
        clock.mockReturnValue(now + PLAYER_ATTEMPT_TIMEOUT_MS + 1);
        return response(body([]));
    });
    try {
        await expect(
            runPlayerSyncAttempt(() =>
                service.getLibraryItems("profile-1", "amazon-1"),
            ),
        ).rejects.toMatchObject({ outcome: "failed" });
    } finally {
        clock.mockRestore();
    }
});

it("fails cancellation before exposing a library snapshot", async () => {
    jest.useFakeTimers();
    post.mockImplementationOnce(
        (_url, _data, config) =>
            new Promise((_resolve, reject) => {
                config?.signal?.addEventListener?.("abort", () =>
                    reject(new Error("cancelled")),
                );
            }),
    );
    try {
        const pending = service.getLibraryItems("profile-1", "amazon-1");
        const rejected = expect(pending).rejects.toMatchObject({
            outcome: "failed",
        });
        await jest.advanceTimersByTimeAsync(30001);
        await rejected;
    } finally {
        jest.useRealTimers();
    }
});

it("shares one complete snapshot between concurrent callers in an attempt", async () => {
    post.mockResolvedValueOnce(response(body([item("a")])));
    await runPlayerSyncAttempt(async () => {
        const [one, again] = await Promise.all([
            service.getLibraryItems("profile-1", "amazon-1"),
            service.getLibraryItems("profile-1", "amazon-1"),
        ]);
        expect(one).toBe(again);
    });
    expect(post).toHaveBeenCalledTimes(1);
});

it("does not request pages when the token cannot be obtained", async () => {
    auth.getSession.mockRejectedValueOnce(
        new ProviderSyncError("reauth_required", "reconnect"),
    );
    await expect(
        service.getLibraryItems("profile-1", "amazon-1"),
    ).rejects.toMatchObject({
        outcome: "reauth_required",
    });
    expect(post).not.toHaveBeenCalled();
});
