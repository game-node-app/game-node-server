import {
    Body,
    Controller,
    HttpCode,
    HttpStatus,
    Post,
    UseGuards,
    UsePipes,
    ValidationPipe,
} from "@nestjs/common";
import { ApiResponse, ApiTags } from "@nestjs/swagger";
import { AuthGuard } from "../auth/auth.guard";
import { Public } from "../auth/public.decorator";
import { Session, SessionContainer } from "../auth/session.decorator";
import {
    FindTranslationsRequestDto,
    TranslationResponseDto,
} from "./dto/find-translations.dto";
import { TranslationReadService } from "./translation-read.service";

const strictValidation = new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
});

@Controller("translations")
@ApiTags("translations")
@UseGuards(AuthGuard)
export class TranslationController {
    constructor(
        private readonly translationReadService: TranslationReadService,
    ) {}

    @Post()
    @Public()
    @UsePipes(strictValidation)
    @HttpCode(HttpStatus.OK)
    @ApiResponse({ status: 200, type: [TranslationResponseDto] })
    findTranslations(
        @Session() session: SessionContainer | undefined,
        @Body() dto: FindTranslationsRequestDto,
    ): Promise<TranslationResponseDto[]> {
        return this.translationReadService.findTranslations(
            session?.getUserId(),
            dto,
        );
    }
}
