import type { Request, Response, NextFunction } from "express";
import { Injectable, Logger } from "@nestjs/common";
import type { NestMiddleware } from "@nestjs/common";

@Injectable()
export class LoggerMiddleware implements NestMiddleware {
    private logger = new Logger("HTTP");

    use(request: Request, response: Response, next: NextFunction): void {
        const { ip, method, originalUrl, path: url } = request;
        const userAgent = request.get("user-agent") || "";

        response.on("finish", () => {
            const { statusCode } = response;
            const contentLength = response.get("content-length");

            this.logger.log(
                `${method} ${originalUrl} ${url} ${statusCode} ${contentLength} - ${userAgent} ${ip}`,
            );
        });

        next();
    }
}
