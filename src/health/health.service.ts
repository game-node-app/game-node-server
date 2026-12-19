import { Injectable } from "@nestjs/common";
import {
    HealthCheckService,
    HealthIndicatorService,
    TypeOrmHealthIndicator,
} from "@nestjs/terminus";
import Redis from "ioredis";
import { getRedisConfig } from "../utils/getRedisConfig";
import type { OnModuleDestroy } from "@nestjs/common";

@Injectable()
export class HealthService implements OnModuleDestroy {
    private readonly clients = new Map<"cache" | "bullmq", Redis>();

    constructor(
        private healthCheckService: HealthCheckService,
        private healthIndicatorService: HealthIndicatorService,
        private typeOrmHealthCheck: TypeOrmHealthIndicator,
    ) {}

    private getRedisClient(target: "cache" | "bullmq" = "cache"): Redis {
        let client = this.clients.get(target);
        if (!client) {
            const { host, port } = getRedisConfig(target);
            client = new Redis({ host, port, maxRetriesPerRequest: 1 });
            this.clients.set(target, client);
        }
        return client;
    }

    private checkRedisHealth(target: "cache" | "bullmq" = "cache") {
        const key = target === "bullmq" ? "bullmq-redis" : "redis";
        const client = this.getRedisClient(target);
        return this.healthIndicatorService
            .check(key)
            .attempt(() => client.ping())
            .withTimeout(1000);
    }

    private checkTypeOrmHealth() {
        return this.typeOrmHealthCheck.pingCheck("typeorm");
    }

    async checkHealth() {
        return this.healthCheckService.check([
            () => this.checkRedisHealth("cache"),
            () => this.checkRedisHealth("bullmq"),
            () => this.checkTypeOrmHealth(),
        ]);
    }

    async onModuleDestroy() {
        for (const client of this.clients.values()) {
            client.disconnect();
        }
        this.clients.clear();
    }
}
