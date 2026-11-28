import { BadRequestException, ValidationPipe } from "@nestjs/common";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { fail } from "./mcp-results";

// Same options as the global pipe in main.ts, so REST rules are not copied into tool schemas.
const pipe = new ValidationPipe({
    transform: true,
    transformOptions: { enableImplicitConversion: true },
    exceptionFactory: (errors) => {
        const [first] = errors;
        const constraints =
            first?.constraints ??
            first?.children?.find((c) => c.constraints)?.constraints;
        const message = constraints
            ? Object.values(constraints)[0]
            : "Invalid input";
        return new BadRequestException(
            first ? `${first.property}: ${message}` : message,
        );
    },
});

/**
 * Validates a plain tool input against an existing request DTO. Returns the DTO on success,
 * or a tool error naming the first invalid field.
 */
export async function validateDto<T extends object>(
    Dto: new () => T,
    plain: object,
): Promise<T | CallToolResult> {
    try {
        return (await pipe.transform(plain, {
            type: "body",
            metatype: Dto,
        })) as T;
    } catch (error) {
        if (error instanceof BadRequestException) {
            return fail(error.message);
        }
        throw error;
    }
}
