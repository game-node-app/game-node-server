import { setPlayerProviderBudget } from "../../player-provider-budget.service";
jest.mock("axios");
// Explicit factory: Bun cannot auto-mock, and a late mock cannot add named exports.
jest.mock("../../../connection/mark-reauth-required", () => ({
    markReauthRequired: jest.fn(),
}));
import axios from "axios";
import { AmazonSyncAuthService } from "./amazon-sync-auth.service";
import { EConnectionAuthStatus } from "../../../connection/connections.constants";
import { markReauthRequired } from "../../../connection/mark-reauth-required";
import invalidRefresh from "../fixtures/invalid-refresh.json";

const post = jest.mocked(axios.post);

let lockValues: Map<string, string>;
const redis = {
    set: jest.fn(async (key: string, value: string) => {
        if (lockValues.has(key)) return null;
        lockValues.set(key, value);
        return "OK";
    }),
    get: jest.fn(async (key: string) => lockValues.get(key)),
    eval: jest.fn(
        async (script: string, _count: number, key: string, token: string) => {
            if (lockValues.get(key) !== token) return 0;
            if (script.includes("DEL")) lockValues.delete(key);
            return 1;
        },
    ),
};
const queue = { client: Promise.resolve(redis) } as any;

const inMinutes = (m: number) => new Date(Date.now() + m * 60_000);
const serial = "A1B2C3D4E5F60718293A4B5C6D7E8F90";
let stored: any;
let connection: any;
const manager = { findOne: jest.fn(async () => connection) };
const transaction = jest.fn(async (work) => work(manager));
const connectionRepo = { findOne: jest.fn(), manager: { transaction } };
const credentialService = {
    getCredentials: jest.fn(async () => stored),
    saveCredentials: jest.fn(async (_id: number, creds: any) => {
        stored = creds;
    }),
};
const service = () =>
    new AmazonSyncAuthService(
        connectionRepo as any,
        credentialService as any,
        queue,
    );
const token = (auth: AmazonSyncAuthService) =>
    auth.getSession("profile-1", "amazon-1").then((s) => s.accessToken);

beforeEach(() => {
    jest.clearAllMocks();
    lockValues = new Map();
    connection = {
        id: 7,
        profileUserId: "profile-1",
        sourceUserId: "amazon-1",
        authStatus: EConnectionAuthStatus.CONNECTED,
    };
    stored = {
        accessToken: "old",
        refreshToken: "refresh",
        expiresAt: inMinutes(60),
        providerMetadata: { deviceSerial: serial },
    };
    connectionRepo.findOne.mockResolvedValue(connection);
    credentialService.getCredentials.mockImplementation(async () => stored);
    credentialService.saveCredentials.mockImplementation(
        async (_id: number, creds: any) => {
            stored = creds;
        },
    );
    (markReauthRequired as jest.Mock).mockImplementation(
        async (_manager, conn) => {
            conn.authStatus = EConnectionAuthStatus.REAUTH_REQUIRED;
        },
    );
    setPlayerProviderBudget({ run: (_provider, work) => work() });
});

describe("AmazonSyncAuthService.getSession", () => {
    it("reuses a token that is valid for more than five minutes", async () => {
        await expect(token(service())).resolves.toBe("old");
        expect(post).not.toHaveBeenCalled();
    });

    it("sends one refresh for two concurrent callers and stores the new expiry", async () => {
        stored.expiresAt = inMinutes(2);
        post.mockImplementation(async () => {
            await new Promise((resolve) => setTimeout(resolve, 10));
            return {
                data: { access_token: "new", expires_in: 3600 },
            } as any;
        });
        const auth = service();
        const tokens = await Promise.all([token(auth), token(auth)]);
        expect(tokens).toEqual(["new", "new"]);
        expect(post).toHaveBeenCalledTimes(1);
        expect(credentialService.saveCredentials).toHaveBeenCalledTimes(1);
        expect(stored).toMatchObject({
            accessToken: "new",
            refreshToken: "refresh",
            providerMetadata: { deviceSerial: serial },
        });
        expect(stored.expiresAt).toBeInstanceOf(Date);
        expect(stored.expiresAt.getTime()).toBeGreaterThan(
            Date.now() + 3_500_000,
        );
    });

    it("replaces the refresh token only when one is returned", async () => {
        stored.expiresAt = inMinutes(1);
        post.mockResolvedValueOnce({
            data: {
                access_token: "new",
                refresh_token: "refresh-2",
                expires_in: 3600,
            },
        } as any);
        await expect(token(service())).resolves.toBe("new");
        expect(credentialService.saveCredentials).toHaveBeenCalledWith(
            7,
            expect.objectContaining({
                accessToken: "new",
                refreshToken: "refresh-2",
                providerMetadata: { deviceSerial: serial },
            }),
            manager,
        );
    });

    it("keeps the current refresh token when the response omits one", async () => {
        stored.expiresAt = inMinutes(1);
        post.mockResolvedValueOnce({
            data: { access_token: "new", expires_in: 3600 },
        } as any);
        await expect(token(service())).resolves.toBe("new");
        expect(credentialService.saveCredentials).toHaveBeenCalledWith(
            7,
            expect.objectContaining({ refreshToken: "refresh" }),
            manager,
        );
    });

    it("rereads credentials under the lock and skips the request if another worker refreshed", async () => {
        stored.expiresAt = inMinutes(1);
        credentialService.getCredentials
            .mockResolvedValueOnce({
                accessToken: "old",
                refreshToken: "refresh",
                expiresAt: inMinutes(1),
                providerMetadata: { deviceSerial: serial },
            })
            .mockResolvedValue({
                accessToken: "fresh",
                refreshToken: "refresh",
                expiresAt: inMinutes(60),
                providerMetadata: { deviceSerial: serial },
            });
        await expect(token(service())).resolves.toBe("fresh");
        expect(post).not.toHaveBeenCalled();
        expect(credentialService.saveCredentials).not.toHaveBeenCalled();
    });

    it("does not persist the refresh when lock ownership is lost", async () => {
        stored.expiresAt = inMinutes(1);
        post.mockImplementationOnce(async () => {
            lockValues.clear();
            return {
                data: { access_token: "new", expires_in: 3600 },
            } as any;
        });
        await expect(token(service())).rejects.toMatchObject({
            outcome: "unavailable",
        });
        expect(credentialService.saveCredentials).not.toHaveBeenCalled();
        expect(markReauthRequired).not.toHaveBeenCalled();
    });

    it("requires reauthentication once for a verified invalid grant", async () => {
        stored.expiresAt = inMinutes(1);
        post.mockRejectedValue({
            response: { status: 400, data: { error: "invalid_grant" } },
        });
        const auth = service();
        await expect(token(auth)).rejects.toMatchObject({
            outcome: "reauth_required",
        });
        await expect(token(auth)).rejects.toMatchObject({
            outcome: "reauth_required",
        });
        expect(transaction).toHaveBeenCalledTimes(1);
        expect(markReauthRequired).toHaveBeenCalledWith(manager, connection);
        expect(credentialService.saveCredentials).not.toHaveBeenCalled();
    });

    it("treats the captured InvalidValue source_token rejection as terminal once", async () => {
        stored.expiresAt = inMinutes(1);
        post.mockRejectedValue({
            response: {
                status: invalidRefresh.status,
                data: invalidRefresh.body,
            },
        });
        const auth = service();
        await expect(token(auth)).rejects.toMatchObject({
            outcome: "reauth_required",
        });
        await expect(token(auth)).rejects.toMatchObject({
            outcome: "reauth_required",
        });
        expect(post).toHaveBeenCalledTimes(1);
        expect(transaction).toHaveBeenCalledTimes(1);
        expect(markReauthRequired).toHaveBeenCalledTimes(1);
        expect(credentialService.saveCredentials).not.toHaveBeenCalled();
    });

    it.each([
        { error: "InvalidToken" },
        { response: { error: { code: "invalid_grant" } } },
    ])("treats a 400 %j rejection as terminal", async (data) => {
        stored.expiresAt = inMinutes(1);
        post.mockRejectedValueOnce({ response: { status: 400, data } });
        await expect(token(service())).rejects.toMatchObject({
            outcome: "reauth_required",
        });
        expect(transaction).toHaveBeenCalledTimes(1);
    });

    it("requires reauthentication once when no refresh token is stored", async () => {
        stored = {
            accessToken: "old",
            expiresAt: inMinutes(1),
            providerMetadata: { deviceSerial: serial },
        };
        const auth = service();
        await expect(token(auth)).rejects.toMatchObject({
            outcome: "reauth_required",
        });
        await expect(token(auth)).rejects.toMatchObject({
            outcome: "reauth_required",
        });
        expect(post).not.toHaveBeenCalled();
        expect(transaction).toHaveBeenCalledTimes(1);
        expect(markReauthRequired).toHaveBeenCalledWith(manager, connection);
    });

    it.each([
        [400, { error: "invalid_request" }],
        [
            400,
            {
                error: "InvalidValue",
                error_description:
                    "The request has an invalid parameter : app_name",
            },
        ],
        [
            400,
            {
                response: {
                    error: {
                        code: "InvalidValue",
                        message:
                            "The request has an invalid parameter : app_version",
                    },
                },
            },
        ],
        [401, { error: "invalid_grant" }],
        [403, { error: "InvalidToken" }],
    ])(
        "treats HTTP %s %j as retryable, not as a terminal grant rejection",
        async (status, data) => {
            stored.expiresAt = inMinutes(1);
            const before = { ...stored };
            post.mockRejectedValueOnce({ response: { status, data } });
            await expect(token(service())).rejects.toBeDefined();
            expect(stored).toEqual(before);
            expect(markReauthRequired).not.toHaveBeenCalled();
            expect(credentialService.saveCredentials).not.toHaveBeenCalled();
        },
    );

    it.each([429, 500])(
        "preserves credentials and status on HTTP %s",
        async (status) => {
            stored.expiresAt = inMinutes(1);
            const before = { ...stored };
            post.mockRejectedValueOnce({ response: { status } });
            await expect(token(service())).rejects.toBeDefined();
            expect(stored).toEqual(before);
            expect(markReauthRequired).not.toHaveBeenCalled();
            expect(lockValues.size).toBe(0);
        },
    );

    it.each([
        {},
        { access_token: "new" },
        { access_token: "new", expires_in: -1 },
        { access_token: "new", expires_in: Infinity },
        { access_token: 7, expires_in: 3600 },
    ])("leaves credentials unchanged on a malformed body %#", async (data) => {
        stored.expiresAt = inMinutes(1);
        const before = { ...stored };
        post.mockResolvedValueOnce({ data } as any);
        await expect(token(service())).rejects.toBeDefined();
        expect(stored).toEqual(before);
        expect(markReauthRequired).not.toHaveBeenCalled();
        expect(lockValues.size).toBe(0);
    });

    it("fails with unavailable when no connection exists", async () => {
        connectionRepo.findOne.mockResolvedValueOnce(null);
        await expect(token(service())).rejects.toMatchObject({
            outcome: "unavailable",
        });
    });
});

describe("AmazonSyncAuthService connection ownership", () => {
    it("looks up the connection by the synced profile, not by the Amazon account", async () => {
        await token(service());
        expect(connectionRepo.findOne).toHaveBeenCalledWith({
            where: { type: "amazongames", profileUserId: "profile-1" },
        });
    });

    it("fails when the profile's row now links another Amazon account", async () => {
        connection.sourceUserId = "amazon-2";
        await expect(token(service())).rejects.toMatchObject({
            outcome: "unavailable",
        });
        expect(credentialService.getCredentials).not.toHaveBeenCalled();
    });

    it("keeps credentials saved by a reconnect during the refresh call", async () => {
        stored.expiresAt = inMinutes(1);
        post.mockImplementationOnce(async () => {
            stored = {
                ...stored,
                accessToken: "reconnected",
                refreshToken: "refresh-new",
            };
            return { data: { access_token: "new", expires_in: 3600 } } as any;
        });
        await expect(token(service())).rejects.toMatchObject({
            outcome: "unavailable",
        });
        expect(credentialService.saveCredentials).not.toHaveBeenCalled();
        expect(stored.refreshToken).toBe("refresh-new");
    });

    it("does not mark a reconnected row for reauthentication after the old grant is rejected", async () => {
        stored.expiresAt = inMinutes(1);
        post.mockImplementationOnce(async () => {
            stored = { ...stored, refreshToken: "refresh-new" };
            throw {
                response: { status: 400, data: { error: "invalid_grant" } },
            };
        });
        await expect(token(service())).rejects.toMatchObject({
            outcome: "unavailable",
        });
        expect(markReauthRequired).not.toHaveBeenCalled();
        expect(connection.authStatus).toBe(EConnectionAuthStatus.CONNECTED);
    });
});

describe("AmazonSyncAuthService.getSession serial", () => {
    it("returns the serial from the same credentials as the token", async () => {
        await expect(
            service().getSession("profile-1", "amazon-1"),
        ).resolves.toEqual({ accessToken: "old", serial });
    });

    it("fails when the stored serial is missing", async () => {
        stored.providerMetadata = null;
        await expect(
            service().getSession("profile-1", "amazon-1"),
        ).rejects.toMatchObject({ outcome: "failed" });
    });
});
