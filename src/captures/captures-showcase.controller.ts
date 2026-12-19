import {
    Body,
    Controller,
    Get,
    Param,
    Post,
    Put,
    UseGuards,
} from "@nestjs/common";
import { ApiCreatedResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { AuthGuard } from "../auth/auth.guard";
import { Public } from "../auth/public.decorator";
import { Session } from "../auth/session.decorator";
import { CapturesShowcaseService } from "./captures-showcase.service";
import {
    ApplyPaletteAccentDto,
    CaptureShowcaseResponseDto,
    UpdateShowcaseDto,
} from "./dto/capture.dto";
import type { SessionContainer } from "../auth/session.decorator";

@Controller("captures/showcase")
@ApiTags("captures")
@UseGuards(AuthGuard)
export class CapturesShowcaseController {
    constructor(
        private readonly capturesShowcaseService: CapturesShowcaseService,
    ) {}

    @Get("user/:userId")
    @Public()
    @ApiOkResponse({ type: CaptureShowcaseResponseDto })
    getShowcase(
        @Session() session: SessionContainer | undefined,
        @Param("userId") userId: string,
    ) {
        return this.capturesShowcaseService.getShowcase(
            userId,
            session?.getUserId(),
        );
    }

    @Put()
    @ApiOkResponse({ type: CaptureShowcaseResponseDto })
    updateShowcase(
        @Session() session: SessionContainer,
        @Body() dto: UpdateShowcaseDto,
    ) {
        return this.capturesShowcaseService.updateShowcase(
            session.getUserId(),
            dto,
        );
    }

    @Post("cover/:captureId")
    @ApiCreatedResponse({ type: CaptureShowcaseResponseDto })
    setCoverCapture(
        @Session() session: SessionContainer,
        @Param("captureId") captureId: string,
    ) {
        return this.capturesShowcaseService.setCoverCapture(
            session.getUserId(),
            captureId,
        );
    }

    @Post("accent")
    @ApiCreatedResponse({ type: ApplyPaletteAccentDto })
    applyPaletteAccent(
        @Session() session: SessionContainer,
        @Body() dto: ApplyPaletteAccentDto,
    ) {
        return this.capturesShowcaseService.applyPaletteAccent(
            session.getUserId(),
            dto,
        );
    }
}
