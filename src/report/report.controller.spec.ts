import { ForbiddenException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ExecutionContextHost } from "@nestjs/core/helpers/execution-context-host";
import { AuthGuard } from "../auth/auth.guard";
import { AuthService } from "../auth/auth.service";
import { ReportController } from "./report.controller";

describe("ReportController roles", () => {
    const activate = (role: string, handler: (...args: any[]) => unknown) =>
        new AuthGuard(new Reflector(), {
            getSession: jest
                .fn()
                .mockResolvedValue({ user: { id: "user-id", role } }),
        } as unknown as AuthService).canActivate(
            new ExecutionContextHost([{}], ReportController, handler),
        );

    it.each(["user", "admin", "mod", "editor"])(
        "lets an account with only the %s role create a report",
        async (role) => {
            await expect(
                activate(role, ReportController.prototype.create),
            ).resolves.toBe(true);
        },
    );

    it.each(["user", "editor"])(
        "keeps the staff queue closed to the %s role",
        async (role) => {
            for (const handler of [
                ReportController.prototype.findAllByLatest,
                ReportController.prototype.findOneById,
                ReportController.prototype.handle,
            ]) {
                await expect(activate(role, handler)).rejects.toBeInstanceOf(
                    ForbiddenException,
                );
            }
        },
    );
});
