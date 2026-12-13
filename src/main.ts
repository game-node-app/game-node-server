// Must stay the first import so instrumentations can patch modules before they load.
import "./tracing";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { ValidationPipe, VersioningType } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { Cache } from "@nestjs/cache-manager";
import type { NestExpressApplication } from "@nestjs/platform-express";
import duration from "dayjs/plugin/duration";
import dayjs from "dayjs";
import { publicImagesDir } from "./utils/constants";
import { urlencoded } from "express";
import { ConfigService } from "@nestjs/config";
import { AuthService } from "./auth/auth.service";
import { mountAuth } from "./auth/mount-auth";
import * as fs from "fs";
import { SQLExceptionFilter } from "./filter/sql-exception.filter";
import { AxiosExceptionFilter } from "./filter/axios-exception.filter";
import {
    initializeTransactionalContext,
    StorageDriver,
} from "typeorm-transactional";
import { Logger } from "nestjs-pino";
import { CACHE_MANAGER } from "@nestjs/cache-manager";
import { setCacheManager } from "./utils/cacheable";
import { CORS_OPTIONS } from "./auth/cors-options";
import { limitConcurrencyPerClient } from "./utils/client-concurrency";
import { dropSpoofedClientIp } from "./utils/client-ip";
import { createMcpBodyParser, jsonExceptMcp } from "./mcp/mcp-body-parser";

dayjs.extend(duration);

async function bootstrap() {
    initializeTransactionalContext({
        storageDriver: StorageDriver.ASYNC_LOCAL_STORAGE,
    });

    // Better Auth reads the raw body, so Nest's parsers are replaced below, after the auth handler.
    const app = await NestFactory.create<NestExpressApplication>(AppModule, {
        bodyParser: false,
    });
    app.enableShutdownHooks();

    app.useLogger(app.get(Logger));

    /**
     * Trust IP Address received from proxy
     */
    if (process.env.NODE_ENV !== "development") {
        app.set("trust proxy", "loopback");
    }

    app.enableVersioning({
        type: VersioningType.URI,
        defaultVersion: "1",
    });

    app.useGlobalFilters(new SQLExceptionFilter(), new AxiosExceptionFilter());

    app.enableCors(CORS_OPTIONS);

    app.use(dropSpoofedClientIp);
    app.use(limitConcurrencyPerClient());

    mountAuth(app.getHttpAdapter().getInstance(), app.get(AuthService));

    // No JSON body needs more than 1 MB; /v1/mcp gets a larger parser after the token check (D9b).
    app.use(jsonExceptMcp);
    app.use(createMcpBodyParser(app.get(ConfigService)));
    app.use(urlencoded({ extended: true }));

    app.useGlobalPipes(
        new ValidationPipe({
            transform: true,
            transformOptions: {
                enableImplicitConversion: true,
            },
        }),
    );

    const cacheManager: Cache = app.get(CACHE_MANAGER);

    setCacheManager(cacheManager);

    const swaggerConfig = new DocumentBuilder()
        .setTitle("GameNode API")
        .setDescription(
            "API docs for the videogame catalog system GameNode. <br><br>Built with love by the GameNode team.",
        )
        .setVersion("1.0")
        .build();

    const swaggerDocument = SwaggerModule.createDocument(app, swaggerConfig);
    if (process.env.NODE_ENV !== "production") {
        const swaggerFileName = "server_swagger.json";
        fs.writeFileSync(swaggerFileName, JSON.stringify(swaggerDocument));
        console.log(
            `Generated JSON of Swagger Documentation: ${swaggerFileName} at the project's root dir.`,
        );
    }

    SwaggerModule.setup("v1/docs", app, swaggerDocument);

    app.useStaticAssets(publicImagesDir, {
        prefix: "/v1/public",
        maxAge: "30d",
    });

    await app.listen(process.env.SERVER_PORT || 5000);
}

bootstrap();
