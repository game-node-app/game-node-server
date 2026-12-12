import {
    Body,
    Controller,
    Get,
    HttpCode,
    HttpStatus,
    Post,
    Put,
    UseGuards,
    UsePipes,
    ValidationPipe,
} from "@nestjs/common";
import { ApiOkResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { AuthGuard } from "../auth/auth.guard";
import { Public } from "../auth/public.decorator";
import { Session } from "../auth/session.decorator";
import {
    FindTranslationsRequestDto,
    TranslationResponseDto,
} from "./dto/find-translations.dto";
import {
    TranslationPreferencesResponseDto,
    UpdateTranslationPreferencesDto,
} from "./dto/translation-preferences.dto";
import { TranslationPreferencesService } from "./translation-preferences.service";
import { TranslationReadService } from "./translation-read.service";
import type { SessionContainer } from "../auth/session.decorator";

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
        private readonly translationPreferencesService: TranslationPreferencesService,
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

    @Get("preferences")
    @ApiOkResponse({ type: TranslationPreferencesResponseDto })
    getPreferences(
        @Session() session: SessionContainer,
    ): Promise<TranslationPreferencesResponseDto> {
        return this.translationPreferencesService.findOrDefaults(
            session.getUserId(),
        );
    }

    @Put("preferences")
    @UsePipes(strictValidation)
    @ApiOkResponse({ type: TranslationPreferencesResponseDto })
    updatePreferences(
        @Session() session: SessionContainer,
        @Body() dto: UpdateTranslationPreferencesDto,
    ): Promise<TranslationPreferencesResponseDto> {
        return this.translationPreferencesService.update(
            session.getUserId(),
            dto,
        );
    }
}
