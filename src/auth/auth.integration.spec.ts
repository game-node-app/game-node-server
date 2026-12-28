import {
    Controller,
    Get,
    Module,
    UseGuards,
    VersioningType,
} from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { CacheModule, CACHE_MANAGER, Cache } from "@nestjs/cache-manager";
import { seconds, ThrottlerModule } from "@nestjs/throttler";
import { Test } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import { BullModule } from "@nestjs/bullmq";
import { DataSource } from "typeorm";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { json } from "express";
import request from "supertest";
import { AuthModule } from "./auth.module";
import { AuthService } from "./auth.service";
import { mountAuth } from "./mount-auth";
import { AuthGuard } from "./auth.guard";
import { CORS_OPTIONS } from "./cors-options";
import { Public } from "./public.decorator";
import { Roles } from "./roles.decorator";
import { Session } from "./session.decorator";
import { EUserRoles } from "../utils/constants";
import { getRedisConfig } from "../utils/getRedisConfig";
import { MCP_TOOL_SCOPES } from "../mcp/mcp.constants";
import { UploadModule } from "../upload/upload.module";
import { NotificationsModule } from "../notifications/notifications.module";
import { ProfileVideoProcessor } from "../profile/profile-video/profile-video.processor";
import type { INestApplication } from "@nestjs/common";
import type { SessionContainer } from "./session.decorator";

/**
 * Runs Better Auth against the dev MySQL (bun run migration:run first). Provider HTTP calls are stubbed on the
 * provider objects, so each sign-in goes through the real /sign-in/social -> /callback/:provider flow.
 */

@Controller("auth-test")
@UseGuards(AuthGuard)
class AuthTestController {
    @Get("me")
    me(@Session() session: SessionContainer) {
        return { userId: session.getUserId() };
    }

    @Get("public")
    @Public()
    anonymous(@Session() session?: SessionContainer) {
        return { userId: session?.getUserId() ?? null };
    }

    @Get("editor")
    @Roles([EUserRoles.EDITOR, EUserRoles.ADMIN])
    editor() {
        return { ok: true };
    }
}

// Stands in for NotificationsModule so the spec doesn't register BullMQ queues against dev Redis.
@Module({})
class NoNotificationsModule {}

type Profile = { id: string; email?: string; emailVerified: boolean };

jest.setTimeout(60000);

const EMAIL_DOMAIN = "auth-int.test";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DAY = 24 * 60 * 60 * 1000;

// The origin-check cases need this app origin trusted; CI sets no TRUSTED_ORIGINS.
const trustedOrigins = new Set(
    (process.env.TRUSTED_ORIGINS ?? "")
        .split(",")
        .map((origin) => origin.trim())
        .filter(Boolean),
);
trustedOrigins.add("http://localhost:3002");
// Production lists the Capacitor scheme in TRUSTED_ORIGINS; the native-client cases need it.
trustedOrigins.add("app.gamenode://");
process.env.TRUSTED_ORIGINS = [...trustedOrigins].join(",");

// Needs a migrated dev database (`docker compose up -d db` then `bun run migration:run`);
// the suite skips instead of failing when DB_* is not configured.
const describeWithDevDatabase =
    process.env.DB_HOST && process.env.DB_DATABASE ? describe : describe.skip;

describeWithDevDatabase("Better Auth integration (dev MySQL)", () => {
    let app: INestApplication;
    let authService: AuthService;
    let dataSource: DataSource;
    let website: string;
    const nextProfile: Record<string, Profile> = {};

    const email = () => `${randomUUID()}@${EMAIL_DOMAIN}`;
    const server = () => app.getHttpServer();
    const ctx = () => authService.auth.$context;

    beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({
            imports: [
                ConfigModule.forRoot({ isGlobal: true }),
                CacheModule.register({ isGlobal: true }),
                // ThrottlerGuard and the Bull root options are pulled in by ProfileVideoModule;
                // both normally come from AppModule.
                ThrottlerModule.forRoot([{ limit: 10, ttl: seconds(60) }]),
                BullModule.forRoot({ connection: getRedisConfig("bullmq") }),
                TypeOrmModule.forRoot({
                    type: "mysql",
                    host: process.env.DB_HOST,
                    port: Number(process.env.DB_PORT),
                    username: process.env.DB_USER,
                    password: process.env.DB_PASS,
                    database: process.env.DB_DATABASE,
                    timezone: "Z",
                    entities: [`${__dirname}/../**/*.entity.ts`],
                    retryAttempts: 0,
                }),
                UploadModule,
                AuthModule,
            ],
            controllers: [AuthTestController],
        })
            .overrideModule(NotificationsModule)
            .useModule(NoNotificationsModule)
            // ProfileVideoModule arrives through AuthModule; its Bull worker has no connection here.
            .overrideProvider(ProfileVideoProcessor)
            .useValue({})
            .compile();

        app = moduleRef.createNestApplication({ bodyParser: false });
        authService = app.get(AuthService);
        dataSource = app.get(DataSource);
        website = app.get(ConfigService).getOrThrow("DOMAIN_WEBSITE");
        app.enableCors(CORS_OPTIONS);
        app.enableVersioning({ type: VersioningType.URI, defaultVersion: "1" });
        mountAuth(app.getHttpAdapter().getInstance(), authService);
        app.use(json());
        await app.init();

        for (const provider of (await ctx()).socialProviders as any[]) {
            provider.validateAuthorizationCode = async () => ({
                accessToken: "stub-access-token",
            });
            provider.accountSubject = ({ profile }: { profile: Profile }) =>
                profile.id;
            provider.getUserInfo = async () => {
                const profile = nextProfile[provider.id];
                return {
                    user: {
                        id: profile.id,
                        email: profile.email,
                        emailVerified: profile.emailVerified,
                        name: "Auth test",
                    },
                    data: profile,
                };
            };
        }
    });

    afterAll(async () => {
        if (!app) return;
        const rows: { id: string }[] = await dataSource.query(
            "SELECT id FROM `user` WHERE email LIKE ?",
            [`%@${EMAIL_DOMAIN}`],
        );
        const ids = rows.map((row) => row.id);
        if (ids.length > 0) {
            await dataSource.query("DELETE FROM library WHERE userId IN (?)", [
                ids,
            ]);
            await dataSource.query("DELETE FROM profile WHERE userId IN (?)", [
                ids,
            ]);
            await dataSource.query("DELETE FROM `user` WHERE id IN (?)", [ids]);
        }
        await app.close();
    });

    /**
     * Drives the provider flow and returns the callback redirect plus, on success, the bearer token.
     * Pass a bearer token to link the identity to that signed-in user instead.
     */
    async function oauth(
        provider: string,
        profile: Profile,
        linkWithToken?: string,
    ) {
        nextProfile[provider] = profile;
        const agent = request.agent(server());
        const start = linkWithToken
            ? agent
                  .post("/v1/auth/link-social")
                  .set("Authorization", `Bearer ${linkWithToken}`)
            : agent.post("/v1/auth/sign-in/social");
        const started = await start
            .set("Origin", website)
            .send({ provider, callbackURL: website })
            .expect(200);
        const state = new URL(started.body.url).searchParams.get("state");
        const callback = await agent
            .get(`/v1/auth/callback/${provider}`)
            .query({ code: "stub-code", state })
            .expect(302);
        const location = new URL(callback.headers.location);
        return {
            error: location.searchParams.get("error"),
            location: callback.headers.location as string,
            token: callback.headers["set-auth-token"] as string | undefined,
            agent,
        };
    }

    async function signIn(provider: string, profile: Profile) {
        const result = await oauth(provider, profile);
        expect(result.error).toBeNull();
        expect(result.token).toBeDefined();
        const me = await bearer("get", "/v1/auth-test/me", result.token!);
        return { ...result, token: result.token!, userId: me.body.userId };
    }

    function bearer(
        method: "get" | "post",
        path: string,
        token: string,
        body?: object,
    ) {
        const req = request(server())
            [method](path)
            .set("Authorization", `Bearer ${token}`)
            .set("Origin", website);
        return body ? req.send(body) : req;
    }

    const usersByEmail = (address: string) =>
        dataSource.query("SELECT * FROM `user` WHERE email = ?", [address]);
    const accountsOf = (userId: string) =>
        dataSource.query("SELECT * FROM account WHERE userId = ?", [userId]);
    const sessionsOf = (userId: string) =>
        dataSource.query("SELECT * FROM session WHERE userId = ?", [userId]);

    async function makeAdmin() {
        const admin = await signIn("google", {
            id: randomUUID(),
            email: email(),
            emailVerified: true,
        });
        await (
            await ctx()
        ).internalAdapter.updateUser(admin.userId, {
            role: "user,admin",
        });
        return admin;
    }

    describe("social sign-in", () => {
        it.each(["google", "discord", "twitter"])(
            "%s creates one user, one account, init records and a session",
            async (provider) => {
                const address = email();
                const { userId, location } = await signIn(provider, {
                    id: randomUUID(),
                    email: address,
                    emailVerified: true,
                });

                expect(location).toBe(website);
                expect(userId).toMatch(UUID);
                const users = await usersByEmail(address);
                expect(users).toHaveLength(1);
                expect(users[0].role).toBe("user");
                expect(await accountsOf(userId)).toHaveLength(1);
                expect(await sessionsOf(userId)).toHaveLength(1);
                for (const [table, column] of [
                    ["profile", "userId"],
                    ["library", "userId"],
                    ["user_level", "userId"],
                ]) {
                    const rows = await dataSource.query(
                        `SELECT 1 FROM ${table} WHERE ${column} = ?`,
                        [userId],
                    );
                    expect(rows).toHaveLength(1);
                }
            },
        );

        it("creates no user or session when the provider returns no email", async () => {
            const before = await dataSource.query(
                "SELECT COUNT(*) AS c FROM `user`",
            );
            const { error, token } = await oauth("twitter", {
                id: randomUUID(),
                emailVerified: false,
            });
            expect(error).toBe("email_not_found");
            expect(token).toBeUndefined();
            expect(
                await dataSource.query("SELECT COUNT(*) AS c FROM `user`"),
            ).toEqual(before);
        });

        it("requests only email, profile and openid from Google without incremental auth", async () => {
            const response = await request(server())
                .post("/v1/auth/sign-in/social")
                .set("Origin", website)
                .send({ provider: "google", callbackURL: website })
                .expect(200);
            const url = new URL(response.body.url);
            expect(url.searchParams.get("include_granted_scopes")).toBeNull();
            expect(url.searchParams.get("scope")?.split(" ").sort()).toEqual([
                "email",
                "openid",
                "profile",
            ]);
        });

        it("rejects an unknown provider without starting a flow", async () => {
            const response = await request(server())
                .post("/v1/auth/sign-in/social")
                .set("Origin", website)
                .send({ provider: "nope", callbackURL: website });
            expect(response.status).toBeGreaterThanOrEqual(400);
            expect(response.body.url).toBeUndefined();
        });

        it("signs a linked identity in to its owner even after its email changes", async () => {
            const identity = randomUUID();
            const first = await signIn("google", {
                id: identity,
                email: email(),
                emailVerified: true,
            });
            const again = await signIn("google", {
                id: identity,
                email: email(),
                emailVerified: true,
            });
            expect(again.userId).toBe(first.userId);
            expect(await accountsOf(first.userId)).toHaveLength(1);
        });

        it("re-runs init on sign-in so a missing profile is created", async () => {
            const identity = randomUUID();
            const address = email();
            const first = await signIn("google", {
                id: identity,
                email: address,
                emailVerified: true,
            });
            await dataSource.query("DELETE FROM profile WHERE userId = ?", [
                first.userId,
            ]);
            await signIn("google", {
                id: identity,
                email: address,
                emailVerified: true,
            });
            expect(
                await dataSource.query(
                    "SELECT 1 FROM profile WHERE userId = ?",
                    [first.userId],
                ),
            ).toHaveLength(1);
        });
    });

    describe("account linking", () => {
        it("links a second provider reporting the same verified email", async () => {
            const address = email();
            const google = await signIn("google", {
                id: randomUUID(),
                email: address,
                emailVerified: true,
            });
            const discord = await signIn("discord", {
                id: randomUUID(),
                email: address.toUpperCase(),
                emailVerified: true,
            });
            expect(discord.userId).toBe(google.userId);
            expect(await usersByEmail(address)).toHaveLength(1);
            expect(await accountsOf(google.userId)).toHaveLength(2);
        });

        it("rejects an unlinked identity whose matching email is unverified", async () => {
            const address = email();
            const google = await signIn("google", {
                id: randomUUID(),
                email: address,
                emailVerified: true,
            });
            const sessionsBefore = (await sessionsOf(google.userId)).length;
            const { error, token } = await oauth("discord", {
                id: randomUUID(),
                email: address,
                emailVerified: false,
            });
            expect(error).toBe("account_not_linked");
            expect(token).toBeUndefined();
            expect(await usersByEmail(address)).toHaveLength(1);
            expect(await accountsOf(google.userId)).toHaveLength(1);
            expect(await sessionsOf(google.userId)).toHaveLength(
                sessionsBefore,
            );
        });

        it("explicitly links a provider with a matching email", async () => {
            const address = email();
            const google = await signIn("google", {
                id: randomUUID(),
                email: address,
                emailVerified: true,
            });
            const { error } = await oauth(
                "twitter",
                { id: randomUUID(), email: address, emailVerified: true },
                google.token,
            );
            expect(error).toBeNull();
            const accounts = await accountsOf(google.userId);
            expect(accounts.map((a: any) => a.providerId).sort()).toEqual([
                "google",
                "twitter",
            ]);
        });

        it("refuses to link an identity owned by another user", async () => {
            const twitterIdentity = randomUUID();
            const ownerEmail = email();
            const owner = await signIn("twitter", {
                id: twitterIdentity,
                email: ownerEmail,
                emailVerified: true,
            });
            const otherEmail = email();
            const other = await signIn("google", {
                id: randomUUID(),
                email: otherEmail,
                emailVerified: true,
            });
            const { error } = await oauth(
                "twitter",
                {
                    id: twitterIdentity,
                    email: otherEmail,
                    emailVerified: true,
                },
                other.token,
            );
            expect(error).toBe("account_already_linked_to_different_user");
            expect(await accountsOf(owner.userId)).toHaveLength(1);
            expect(await accountsOf(other.userId)).toHaveLength(1);
        });

        it("lists and unlinks one of several providers, but never the last", async () => {
            const address = email();
            const discordIdentity = randomUUID();
            const google = await signIn("google", {
                id: randomUUID(),
                email: address,
                emailVerified: true,
            });
            await signIn("discord", {
                id: discordIdentity,
                email: address,
                emailVerified: true,
            });
            const listed = await bearer(
                "get",
                "/v1/auth/list-accounts",
                google.token,
            ).expect(200);
            expect(listed.body.map((a: any) => a.providerId).sort()).toEqual([
                "discord",
                "google",
            ]);

            const accountIdOf = (providerId: string) =>
                listed.body.find((a: any) => a.providerId === providerId).id;
            await bearer("post", "/v1/auth/unlink-account", google.token, {
                accountId: accountIdOf("discord"),
            }).expect(200);
            expect(await accountsOf(google.userId)).toHaveLength(1);

            const last = await bearer(
                "post",
                "/v1/auth/unlink-account",
                google.token,
                { accountId: accountIdOf("google") },
            );
            expect(last.status).toBe(400);
            expect(await accountsOf(google.userId)).toHaveLength(1);

            // The removed link no longer resolves to this user: with the email unverified it can't relink either.
            const { error } = await oauth("discord", {
                id: discordIdentity,
                email: address,
                emailVerified: false,
            });
            expect(error).toBe("account_not_linked");
        });
    });

    describe("allowed client origins and native app scheme", () => {
        const NATIVE = "app.gamenode://";
        const startSignIn = (
            callbackURL: string,
            headers: Record<string, string> = { Origin: website },
        ) =>
            request(server())
                .post("/v1/auth/sign-in/social")
                .set(headers)
                .send({ provider: "google", callbackURL });

        // Better Auth turns URL validation off under NODE_ENV=test; these cases need the production behavior.
        beforeAll(async () => {
            (await ctx()).skipOriginCheck = false;
        });
        afterAll(async () => {
            (await ctx()).skipOriginCheck = true;
        });

        it("accepts a callback URL on a TRUSTED_ORIGINS origin and rejects an unlisted one", async () => {
            const trusted = await startSignIn("http://localhost:3002/home");
            expect(trusted.status).toBe(200);
            expect(trusted.body.url).toBeDefined();

            const untrusted = await startSignIn("https://evil.example/");
            expect(untrusted.status).toBeGreaterThanOrEqual(400);
            expect(untrusted.body.url).toBeUndefined();
        });

        it("returns redirect:false to a native client", async () => {
            const response = await startSignIn(`${NATIVE}home`, {
                "capacitor-origin": NATIVE,
            }).expect(200);
            expect(response.body.redirect).toBe(false);
            expect(response.body.url).toBeDefined();
        });

        it("starts the provider flow through the authorization proxy with a state cookie", async () => {
            const started = await startSignIn(`${NATIVE}home`, {
                "capacitor-origin": NATIVE,
            }).expect(200);
            const proxy = await request(server())
                .get("/v1/auth/capacitor-authorization-proxy")
                .query({ authorizationURL: started.body.url })
                .expect(302);
            expect(proxy.headers.location).toBe(started.body.url);
            expect(String(proxy.headers["set-cookie"])).toContain(
                "better-auth.state=",
            );
        });

        it("hands a working session token back to the app scheme", async () => {
            nextProfile.google = {
                id: randomUUID(),
                email: email(),
                emailVerified: true,
            };
            const agent = request.agent(server());
            const started = await agent
                .post("/v1/auth/sign-in/social")
                .set("capacitor-origin", NATIVE)
                .send({ provider: "google", callbackURL: `${NATIVE}home` })
                .expect(200);
            const state = new URL(started.body.url).searchParams.get("state");
            const callback = await agent
                .get("/v1/auth/callback/google")
                .query({ code: "stub-code", state })
                .expect(302);

            const location = new URL(callback.headers.location);
            expect(`${location.protocol}//${location.host}`).toBe(
                "app.gamenode://home",
            );
            const cookie = location.searchParams.get("cookie")!;
            expect(cookie).toContain("better-auth.session_token=");
            // The app sends this cookie value as a bearer token; Better Auth accepts the signed form.
            const token = decodeURIComponent(
                cookie.match(/better-auth\.session_token=([^;]+)/)![1],
            );
            await bearer("get", "/v1/auth-test/me", token).expect(200);
        });

        it("allows a preflight carrying capacitor-origin", async () => {
            const response = await request(server())
                .options("/v1/auth/sign-in/social")
                .set({
                    Origin: "https://localhost",
                    "Access-Control-Request-Method": "POST",
                    "Access-Control-Request-Headers":
                        "content-type,capacitor-origin",
                })
                .expect(204);
            expect(response.headers["access-control-allow-headers"]).toContain(
                "capacitor-origin",
            );
            expect(response.headers["access-control-max-age"]).toBe("7200");
        });
    });

    describe("session resolution", () => {
        it("accepts a valid bearer token or session cookie and rejects anything else", async () => {
            const result = await oauth("google", {
                id: randomUUID(),
                email: email(),
                emailVerified: true,
            });
            await bearer("get", "/v1/auth-test/me", result.token!).expect(200);
            await result.agent.get("/v1/auth-test/me").expect(200);
            await request(server()).get("/v1/auth-test/me").expect(401);
            await bearer("get", "/v1/auth-test/me", "not-a-token").expect(401);
        });

        it("runs public routes anonymously and still exposes a signed-in user", async () => {
            const anonymous = await request(server())
                .get("/v1/auth-test/public")
                .expect(200);
            expect(anonymous.body).toEqual({ userId: null });
            const { token, userId } = await signIn("google", {
                id: randomUUID(),
                email: email(),
                emailVerified: true,
            });
            const signedIn = await bearer(
                "get",
                "/v1/auth-test/public",
                token,
            ).expect(200);
            expect(signedIn.body).toEqual({ userId });
        });

        it("rejects a token after sign-out", async () => {
            const { token } = await signIn("google", {
                id: randomUUID(),
                email: email(),
                emailVerified: true,
            });
            await bearer("post", "/v1/auth/sign-out", token, {}).expect(200);
            await bearer("get", "/v1/auth-test/me", token).expect(401);
        });
    });

    describe("roles and admin API", () => {
        it("gives 403 on role-restricted routes without a matching role", async () => {
            const { token } = await signIn("google", {
                id: randomUUID(),
                email: email(),
                emailVerified: true,
            });
            await bearer("get", "/v1/auth-test/editor", token).expect(403);
        });

        it("ignores a role sent by the client", async () => {
            const { token, userId } = await signIn("google", {
                id: randomUUID(),
                email: email(),
                emailVerified: true,
            });
            await bearer("post", "/v1/auth/update-user", token, {
                role: "admin",
            });
            expect(await authService.getUserRoles(userId)).toEqual(["user"]);
        });

        it("lets an admin list users and set roles to user,editor", async () => {
            const admin = await makeAdmin();
            const target = await signIn("google", {
                id: randomUUID(),
                email: email(),
                emailVerified: true,
            });

            const list = await bearer(
                "get",
                "/v1/auth/admin/list-users?limit=1000",
                admin.token,
            ).expect(200);
            const listed = list.body.users.find(
                (u: any) => u.id === target.userId,
            );
            expect(listed).toMatchObject({ role: "user" });
            expect(listed).toHaveProperty("banned");

            await bearer("post", "/v1/auth/admin/set-role", admin.token, {
                userId: target.userId,
                role: ["user", "editor"],
            }).expect(200);
            expect(await authService.getUserRoles(target.userId)).toEqual([
                "user",
                "editor",
            ]);
            await bearer("get", "/v1/auth-test/editor", target.token).expect(
                200,
            );
        });

        it("rejects an unknown role", async () => {
            const admin = await makeAdmin();
            const target = await signIn("google", {
                id: randomUUID(),
                email: email(),
                emailVerified: true,
            });
            const response = await bearer(
                "post",
                "/v1/auth/admin/set-role",
                admin.token,
                { userId: target.userId, role: "superuser" },
            );
            expect(response.status).toBeGreaterThanOrEqual(400);
            expect(await authService.getUserRoles(target.userId)).toEqual([
                "user",
            ]);
        });

        it.each(["user", "user,mod", "user,editor"])(
            "gives 403 on admin operations to %s",
            async (role) => {
                const caller = await signIn("google", {
                    id: randomUUID(),
                    email: email(),
                    emailVerified: true,
                });
                const target = await signIn("google", {
                    id: randomUUID(),
                    email: email(),
                    emailVerified: true,
                });
                await (
                    await ctx()
                ).internalAdapter.updateUser(caller.userId, {
                    role,
                });
                await bearer(
                    "get",
                    "/v1/auth/admin/list-users",
                    caller.token,
                ).expect(403);
                await bearer("post", "/v1/auth/admin/ban-user", caller.token, {
                    userId: target.userId,
                }).expect(403);
                await bearer("post", "/v1/auth/admin/set-role", caller.token, {
                    userId: target.userId,
                    role: "admin",
                }).expect(403);
                expect(await authService.getUserRoles(target.userId)).toEqual([
                    "user",
                ]);
                expect(
                    (await authService.getLockoutStates([target.userId])).get(
                        target.userId,
                    ),
                ).toEqual({ isSuspended: false, isBanned: false });
            },
        );

        it("rejects impersonation even for an admin", async () => {
            const admin = await makeAdmin();
            const target = await signIn("google", {
                id: randomUUID(),
                email: email(),
                emailVerified: true,
            });
            const sessionsBefore = (await sessionsOf(target.userId)).length;
            await bearer(
                "post",
                "/v1/auth/admin/impersonate-user",
                admin.token,
                { userId: target.userId },
            ).expect(403);
            expect(await sessionsOf(target.userId)).toHaveLength(
                sessionsBefore,
            );
        });
    });

    describe("lockouts", () => {
        it("revokes sessions at once and rejects sign-in while active", async () => {
            const identity = randomUUID();
            const address = email();
            const { token, userId } = await signIn("google", {
                id: identity,
                email: address,
                emailVerified: true,
            });

            await authService.lockOut(userId, {
                reason: "test",
                expiresIn: 14 * DAY,
            });

            await bearer("get", "/v1/auth-test/me", token).expect(401);
            expect(await sessionsOf(userId)).toHaveLength(0);
            expect(
                (await authService.getLockoutStates([userId])).get(userId),
            ).toEqual({ isSuspended: true, isBanned: false });
            const retry = await oauth("google", {
                id: identity,
                email: address,
                emailVerified: true,
            });
            expect(retry.error).toBe("BANNED_USER");
            expect(retry.token).toBeUndefined();
            expect(await sessionsOf(userId)).toHaveLength(0);
        });

        it("reports a lockout without expiry as a ban", async () => {
            const { userId } = await signIn("google", {
                id: randomUUID(),
                email: email(),
                emailVerified: true,
            });
            await authService.lockOut(userId, { reason: "test" });
            expect(
                (await authService.getLockoutStates([userId])).get(userId),
            ).toEqual({ isSuspended: false, isBanned: true });
        });

        it("lets a user sign in once their suspension has expired", async () => {
            const identity = randomUUID();
            const address = email();
            const { userId } = await signIn("google", {
                id: identity,
                email: address,
                emailVerified: true,
            });
            await (
                await ctx()
            ).internalAdapter.updateUser(userId, {
                banned: true,
                banReason: "test",
                banExpires: new Date(Date.now() - DAY),
            });
            expect(
                (await authService.getLockoutStates([userId])).get(userId),
            ).toEqual({ isSuspended: false, isBanned: false });
            const again = await signIn("google", {
                id: identity,
                email: address,
                emailVerified: true,
            });
            expect(again.userId).toBe(userId);
        });
    });

    describe("user administration helpers", () => {
        const lockoutCache = () => app.get<Cache>(CACHE_MANAGER);

        it("unlocks a banned user, clears the ban fields and the lockout cache", async () => {
            const identity = randomUUID();
            const address = email();
            const { userId } = await signIn("google", {
                id: identity,
                email: address,
                emailVerified: true,
            });
            await authService.lockOut(userId, { reason: "test" });
            await lockoutCache().del("auth:locked-users");
            expect(await authService.getLockedUserIds()).toContain(userId);

            await authService.unlock(userId);

            expect(
                (await authService.getLockoutStates([userId])).get(userId),
            ).toEqual({ isSuspended: false, isBanned: false });
            const [row] = await dataSource.query(
                "SELECT banned, banReason, banExpires FROM `user` WHERE id = ?",
                [userId],
            );
            expect(row.banned).toBeFalsy();
            expect(row.banReason).toBeNull();
            expect(row.banExpires).toBeNull();
            // The cached list is dropped, not rebuilt from the pre-unlock data.
            expect(await authService.getLockedUserIds()).not.toContain(userId);
            const again = await signIn("google", {
                id: identity,
                email: address,
                emailVerified: true,
            });
            expect(again.userId).toBe(userId);
        });

        it("sets the comma-separated roles getUserRoles reads", async () => {
            const { userId } = await signIn("google", {
                id: randomUUID(),
                email: email(),
                emailVerified: true,
            });

            await authService.setRoles(userId, [
                EUserRoles.USER,
                EUserRoles.EDITOR,
            ]);

            expect(await authService.getUserRoles(userId)).toEqual([
                "user",
                "editor",
            ]);
            const [row] = await dataSource.query(
                "SELECT role FROM `user` WHERE id = ?",
                [userId],
            );
            expect(row.role).toBe("user,editor");
        });

        it("rejects an empty or unknown role list without changing roles", async () => {
            const { userId } = await signIn("google", {
                id: randomUUID(),
                email: email(),
                emailVerified: true,
            });

            await expect(authService.setRoles(userId, [])).rejects.toThrow(
                "Roles must be a non-empty subset",
            );
            await expect(
                authService.setRoles(userId, [EUserRoles.USER, "superuser"]),
            ).rejects.toThrow("Roles must be a non-empty subset");

            expect(await authService.getUserRoles(userId)).toEqual(["user"]);
        });

        it("finds users by ids and by email", async () => {
            const address = email();
            const first = await signIn("google", {
                id: randomUUID(),
                email: email(),
                emailVerified: true,
            });
            const second = await signIn("google", {
                id: randomUUID(),
                email: address,
                emailVerified: true,
            });
            await authService.setRoles(second.userId, [
                EUserRoles.USER,
                EUserRoles.MOD,
            ]);
            await authService.lockOut(first.userId, {
                reason: "test",
                expiresIn: 3 * DAY,
            });

            const byIds = await authService.findUsers({
                ids: [first.userId, second.userId],
            });
            expect(byIds.map((user) => user.id).sort()).toEqual(
                [first.userId, second.userId].sort(),
            );
            const mod = byIds.find((user) => user.id === second.userId)!;
            expect(mod).toMatchObject({
                email: address,
                roles: ["user", "mod"],
                banned: false,
                banReason: null,
                banExpires: null,
            });
            expect(mod.createdAt).toBeInstanceOf(Date);
            const suspended = byIds.find((user) => user.id === first.userId)!;
            expect(suspended).toMatchObject({
                banned: true,
                banReason: "test",
            });
            expect(suspended.banExpires).toBeInstanceOf(Date);

            const byEmail = await authService.findUsers({ email: address });
            expect(byEmail).toHaveLength(1);
            expect(byEmail[0].id).toBe(second.userId);

            expect(await authService.findUsers({})).toEqual([]);
            expect(await authService.findUsers({ ids: [] })).toEqual([]);
        });
    });

    describe("MCP discovery", () => {
        let api: string;
        beforeAll(() => {
            api = app.get(ConfigService).getOrThrow("DOMAIN_API");
        });

        it("publishes protected-resource metadata for the MCP endpoint", async () => {
            const { body } = await request(server())
                .get("/.well-known/oauth-protected-resource/v1/mcp")
                .expect(200);
            expect(body.resource).toBe(`${api}/v1/mcp`);
            expect(body.authorization_servers).toEqual([`${api}/v1/auth`]);
            expect(body.scopes_supported).toEqual(
                expect.arrayContaining([
                    "games:read",
                    "posts:write",
                    "mappings:write",
                    "profile:read",
                    "profile:write",
                    "social:read",
                    "social:write",
                    "play:read",
                    "play:write",
                    "admin:read",
                    "admin:write",
                    "admin:moderation",
                    "blog:write",
                ]),
            );
        });

        it.each([
            "/.well-known/oauth-authorization-server/v1/auth",
            "/.well-known/oauth-authorization-server",
        ])("publishes authorization-server metadata at %s", async (path) => {
            const { body } = await request(server()).get(path).expect(200);
            expect(body.issuer).toBe(`${api}/v1/auth`);
            expect(body.code_challenge_methods_supported).toEqual(["S256"]);
            expect(body.client_id_metadata_document_supported).toBe(true);
            for (const endpoint of [
                "authorization_endpoint",
                "token_endpoint",
                "registration_endpoint",
                "revocation_endpoint",
                "jwks_uri",
            ]) {
                expect(body[endpoint]).toContain(`${api}/v1/auth/`);
            }
        });
    });

    describe("MCP OAuth flow", () => {
        const REDIRECT = "http://127.0.0.1:53682/callback";
        const SCOPES = ["games:read", "posts:write", "offline_access"];
        let api: string;
        beforeAll(() => {
            api = app.get(ConfigService).getOrThrow("DOMAIN_API");
        });

        const claims = (jwt: string) =>
            JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString());

        async function registerClient() {
            const { body } = await request(server())
                .post("/v1/auth/oauth2/register")
                .send({
                    client_name: "Test MCP client",
                    redirect_uris: [REDIRECT],
                    token_endpoint_auth_method: "none",
                    grant_types: ["authorization_code", "refresh_token"],
                })
                .expect(201);
            // Exercise URL-length IDs through consent, token exchange and refresh.
            const clientId = (body.client_id as string).padEnd(255, "x");
            const resources = await dataSource.query(
                "SELECT * FROM oauthClientResource WHERE clientId = ?",
                [body.client_id],
            );
            await dataSource.query(
                "DELETE FROM oauthClientResource WHERE clientId = ?",
                [body.client_id],
            );
            await dataSource.query(
                "UPDATE oauthClient SET clientId = ? WHERE clientId = ?",
                [clientId, body.client_id],
            );
            for (const resource of resources) {
                await dataSource.query(
                    "INSERT INTO oauthClientResource (id, clientId, resourceId, metadata, createdAt) VALUES (?, ?, ?, ?, ?)",
                    [
                        resource.id,
                        clientId,
                        resource.resourceId,
                        resource.metadata,
                        resource.createdAt,
                    ],
                );
            }
            return clientId;
        }

        function authorize(
            clientId: string,
            token: string | undefined,
            pkce: { challenge?: string } = {},
            scope = SCOPES,
        ) {
            const req = request(server())
                .get("/v1/auth/oauth2/authorize")
                .query({
                    response_type: "code",
                    client_id: clientId,
                    redirect_uri: REDIRECT,
                    scope: scope.join(" "),
                    state: "s",
                    resource: `${api}/v1/mcp`,
                    ...(pkce.challenge && {
                        code_challenge: pkce.challenge,
                        code_challenge_method: "S256",
                    }),
                });
            return token ? req.set("Authorization", `Bearer ${token}`) : req;
        }

        /** Signs a user in, runs authorize + consent and returns the tokens of the first exchange. */
        async function connect(scope = SCOPES) {
            const user = await signIn("google", {
                id: randomUUID(),
                email: email(),
                emailVerified: true,
            });
            const clientId = await registerClient();
            const verifier = randomBytes(32).toString("base64url");
            const challenge = createHash("sha256")
                .update(verifier)
                .digest("base64url");
            const authorized = await authorize(
                clientId,
                user.token,
                { challenge },
                scope,
            ).expect(302);
            const consentUrl = new URL(authorized.headers.location);
            const consent = await bearer(
                "post",
                "/v1/auth/oauth2/consent",
                user.token,
                {
                    accept: true,
                    scope: scope.join(" "),
                    oauth_query: consentUrl.search.slice(1),
                },
            ).expect(200);
            const redirect = new URL(consent.body.url);
            const token = (params: Record<string, string>) =>
                request(server())
                    .post("/v1/auth/oauth2/token")
                    .type("form")
                    .send({ client_id: clientId, ...params });
            const exchanged = await token({
                grant_type: "authorization_code",
                code: redirect.searchParams.get("code")!,
                code_verifier: verifier,
                redirect_uri: REDIRECT,
                resource: `${api}/v1/mcp`,
            });
            return { user, clientId, consentUrl, redirect, exchanged, token };
        }

        it("rejects authorization without PKCE", async () => {
            const clientId = await registerClient();
            const user = await signIn("google", {
                id: randomUUID(),
                email: email(),
                emailVerified: true,
            });
            const response = await authorize(clientId, user.token);
            expect(response.headers.location).toContain(REDIRECT);
            expect(
                new URL(response.headers.location).searchParams.get("error"),
            ).toBe("invalid_request");
        });

        it("sends a signed-out user to the website sign-in page", async () => {
            const clientId = await registerClient();
            const response = await authorize(clientId, undefined, {
                challenge: "x".repeat(43),
            }).expect(302);
            expect(
                response.headers.location.startsWith(`${website}/auth`),
            ).toBe(true);
        });

        it("issues an audience-bound JWT limited to the approved scopes", async () => {
            const { user, consentUrl, exchanged } = await connect();
            expect(consentUrl.href.startsWith(`${website}/oauth/consent`)).toBe(
                true,
            );
            expect(exchanged.status).toBe(200);
            const payload = claims(exchanged.body.access_token);
            expect(payload.aud).toBe(`${api}/v1/mcp`);
            expect(payload.iss).toBe(`${api}/v1/auth`);
            expect(payload.sub).toBe(user.userId);
            expect(payload.scope.split(" ").sort()).toEqual([...SCOPES].sort());
            expect(exchanged.body.refresh_token).toBeDefined();
        });

        it("keeps a token issued before this change able to call add_game_to_library", async () => {
            const oldScopes = ["games:read", "library:write", "offline_access"];
            const { exchanged } = await connect(oldScopes);
            const granted = claims(exchanged.body.access_token).scope.split(
                " ",
            );
            expect(granted.sort()).toEqual([...oldScopes].sort());
            // add_game_to_library already takes library:write, so the call needs no step-up.
            expect(granted).toContain(MCP_TOOL_SCOPES.add_game_to_library);
        });

        it("rotates refresh tokens and rejects reuse after the grace window", async () => {
            const { exchanged, token } = await connect();
            const first = exchanged.body.refresh_token;
            const rotated = await token({
                grant_type: "refresh_token",
                refresh_token: first,
            }).expect(200);
            expect(rotated.body.refresh_token).not.toBe(first);
            // Age the rotation past the 30 s reuse window instead of sleeping.
            await dataSource.query(
                "UPDATE oauthRefreshToken SET rotationReplayExpiresAt = ? WHERE rotatedAt IS NOT NULL",
                [new Date(Date.now() - 60_000)],
            );
            const replay = await token({
                grant_type: "refresh_token",
                refresh_token: first,
            });
            expect(replay.status).toBe(400);
            expect(replay.body.error).toBe("invalid_grant");
        });

        it("refuses a CIMD client_id that resolves to a private address", async () => {
            const user = await signIn("google", {
                id: randomUUID(),
                email: email(),
                emailVerified: true,
            });
            const response = await request(server())
                .get("/v1/auth/oauth2/authorize")
                .set("Authorization", `Bearer ${user.token}`)
                .query({
                    response_type: "code",
                    client_id: "https://127.0.0.1/client.json",
                    redirect_uri: REDIRECT,
                    scope: "games:read",
                    code_challenge: "x".repeat(43),
                    code_challenge_method: "S256",
                });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("invalid_client");
            expect(response.body.error_description).toContain("private");
            expect(
                await dataSource.query(
                    "SELECT 1 FROM oauthClient WHERE clientId = ?",
                    ["https://127.0.0.1/client.json"],
                ),
            ).toHaveLength(0);
        });

        it("does not accept an MCP access token as a REST session", async () => {
            const { exchanged } = await connect();
            await bearer(
                "get",
                "/v1/auth-test/me",
                exchanged.body.access_token,
            ).expect(401);
        });

        it("revokes refresh tokens and consents when the user is locked out", async () => {
            const { user, exchanged, token } = await connect();
            await authService.lockOut(user.userId, { reason: "test" });
            expect(
                await dataSource.query(
                    "SELECT 1 FROM oauthConsent WHERE userId = ?",
                    [user.userId],
                ),
            ).toHaveLength(0);
            const refreshed = await token({
                grant_type: "refresh_token",
                refresh_token: exchanged.body.refresh_token,
            });
            expect(refreshed.status).toBe(400);
            expect(refreshed.body.error).toBe("invalid_grant");
        });

        it("revokes sessions and MCP grants without banning on revokeAccess", async () => {
            const { user, exchanged, token } = await connect();

            await authService.revokeAccess(user.userId);

            await bearer("get", "/v1/auth-test/me", user.token).expect(401);
            expect(await sessionsOf(user.userId)).toHaveLength(0);
            for (const table of ["oauthRefreshToken", "oauthConsent"]) {
                expect(
                    await dataSource.query(
                        `SELECT 1 FROM ${table} WHERE userId = ?`,
                        [user.userId],
                    ),
                ).toHaveLength(0);
            }
            expect(
                (await authService.getLockoutStates([user.userId])).get(
                    user.userId,
                ),
            ).toEqual({ isSuspended: false, isBanned: false });
            const refreshed = await token({
                grant_type: "refresh_token",
                refresh_token: exchanged.body.refresh_token,
            });
            expect(refreshed.status).toBe(400);
            expect(refreshed.body.error).toBe("invalid_grant");
        });
    });
});
