import { Controller, Get } from "@nestjs/common";
import { HealthService } from "./health.service";
import { ApiTags } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";

// Probes come from the proxy with no client IP, so they all share one rate-limit bucket; a 429 here makes the
// proxy drop every replica from rotation.
@SkipThrottle()
@Controller("health")
@ApiTags("health")
export class HealthController {
    constructor(private healthService: HealthService) {}

    @Get()
    async health() {
        return this.healthService.checkHealth();
    }
}
