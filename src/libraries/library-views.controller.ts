import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    Param,
    Patch,
    Post,
    Put,
    UseGuards,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { AuthGuard } from "../auth/auth.guard";
import { Session } from "../auth/session.decorator";
import { LibraryViewsService } from "./library-views.service";
import { CreateLibraryViewDto } from "./dto/create-library-view.dto";
import { UpdateLibraryViewDto } from "./dto/update-library-view.dto";
import { UpdateLibraryViewOrderDto } from "./dto/update-library-view-order.dto";
import type { SessionContainer } from "../auth/session.decorator";

@Controller("libraries/views")
@ApiTags("library-views")
@UseGuards(AuthGuard)
export class LibraryViewsController {
    constructor(private readonly libraryViewsService: LibraryViewsService) {}

    @Get()
    async findOwn(@Session() session: SessionContainer) {
        return this.libraryViewsService.findAllByUserId(session.getUserId());
    }

    @Post()
    async create(
        @Session() session: SessionContainer,
        @Body() dto: CreateLibraryViewDto,
    ) {
        return this.libraryViewsService.create(session.getUserId(), dto);
    }

    @Put("order")
    @HttpCode(HttpStatus.NO_CONTENT)
    async saveOrder(
        @Session() session: SessionContainer,
        @Body() dto: UpdateLibraryViewOrderDto,
    ) {
        await this.libraryViewsService.saveOrder(session.getUserId(), dto);
    }

    @Patch(":id")
    async update(
        @Session() session: SessionContainer,
        @Param("id") viewId: string,
        @Body() dto: UpdateLibraryViewDto,
    ) {
        return this.libraryViewsService.update(
            session.getUserId(),
            viewId,
            dto,
        );
    }

    @Delete(":id")
    @HttpCode(HttpStatus.NO_CONTENT)
    async delete(
        @Session() session: SessionContainer,
        @Param("id") viewId: string,
    ) {
        await this.libraryViewsService.delete(session.getUserId(), viewId);
    }
}
