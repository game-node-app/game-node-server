import {
    ForbiddenException,
    Injectable,
    Logger,
    UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AuthService, parseRoles } from "./auth.service";
import type { SessionContainer } from "./session.decorator";
import type { CanActivate, ExecutionContext } from "@nestjs/common";

/**
 * Default AuthGuard that checks for a valid session (Better Auth cookie or Authorization: Bearer token).
 * Use 'Public()' decorator to bypass authentication
 * (session info will still be available if user is logged in)
 */
@Injectable()
export class AuthGuard implements CanActivate {
    private readonly logger = new Logger(AuthGuard.name);

    constructor(
        private readonly reflector: Reflector,
        private readonly authService: AuthService,
    ) {}

    async canActivate(context: ExecutionContext): Promise<boolean> {
        const ctxType = context.getType<"http" | "rmq">();

        if (ctxType !== "http") {
            this.logger.warn(
                `Warning: AuthGuard can't be used in a non-HTTP context!`,
            );

            return true;
        }

        const request = context.switchToHttp().getRequest();

        // Handler metadata wins; class-level decorators apply to every route.
        const targets = [context.getHandler(), context.getClass()];

        const isPublic = this.reflector.getAllAndOverride<boolean>(
            "isPublic",
            targets,
        );

        const requiredRoles = this.reflector.getAllAndOverride<
            string[] | undefined
        >("roles", targets);

        const result = await this.authService.getSession(request);

        if (!result) {
            if (isPublic) return true;
            throw new UnauthorizedException();
        }

        request.session = {
            ...result,
            getUserId: () => result.user.id,
        } satisfies SessionContainer;

        if (requiredRoles && requiredRoles.length > 0) {
            const roles = parseRoles(result.user.role);
            if (!requiredRoles.some((role) => roles.includes(role))) {
                throw new ForbiddenException();
            }
        }

        return true;
    }
}
