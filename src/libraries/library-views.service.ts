import { HttpException, HttpStatus, Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { LibraryView } from "./entities/library-view.entity";
import { Library } from "./entities/library.entity";
import { CreateLibraryViewDto } from "./dto/create-library-view.dto";
import { UpdateLibraryViewDto } from "./dto/update-library-view.dto";
import { UpdateLibraryViewOrderDto } from "./dto/update-library-view-order.dto";
import { MAX_LIBRARY_VIEWS } from "./library-views.constants";

@Injectable()
export class LibraryViewsService {
    constructor(
        @InjectRepository(LibraryView)
        private readonly libraryViewRepository: Repository<LibraryView>,
    ) {}

    async findAllByUserId(userId: string): Promise<LibraryView[]> {
        return this.libraryViewRepository.find({
            where: { libraryUserId: userId },
            order: { position: "ASC" },
        });
    }

    async create(
        userId: string,
        dto: CreateLibraryViewDto,
    ): Promise<LibraryView> {
        return this.libraryViewRepository.manager.transaction(
            async (manager) => {
                const library = await manager.getRepository(Library).findOne({
                    where: { userId },
                    lock: { mode: "pessimistic_write" },
                });
                if (!library) {
                    throw new HttpException(
                        "No library found for the given ID.",
                        HttpStatus.NOT_FOUND,
                    );
                }

                const repository = manager.getRepository(LibraryView);
                const count = await repository.count({
                    where: { libraryUserId: userId },
                });
                if (count >= MAX_LIBRARY_VIEWS) {
                    throw new HttpException(
                        "Saved view limit reached.",
                        HttpStatus.BAD_REQUEST,
                    );
                }

                if (dto.isDefault) {
                    await repository.update(
                        { libraryUserId: userId, isDefault: true },
                        { isDefault: false },
                    );
                }

                const last = await repository.findOne({
                    where: { libraryUserId: userId },
                    order: { position: "DESC" },
                });
                return repository.save(
                    repository.create({
                        libraryUserId: userId,
                        name: dto.name,
                        query: dto.query,
                        showInSidebar: dto.showInSidebar ?? false,
                        isDefault: dto.isDefault ?? false,
                        position: (last?.position ?? -1) + 1,
                    }),
                );
            },
        );
    }

    async update(
        userId: string,
        viewId: string,
        dto: UpdateLibraryViewDto,
    ): Promise<LibraryView> {
        return this.libraryViewRepository.manager.transaction(
            async (manager) => {
                const library = await manager.getRepository(Library).findOne({
                    where: { userId },
                    lock: { mode: "pessimistic_write" },
                });
                if (!library) {
                    throw new HttpException(
                        "No library found for the given ID.",
                        HttpStatus.NOT_FOUND,
                    );
                }

                const repository = manager.getRepository(LibraryView);
                const view = await repository.findOne({
                    where: { id: viewId, libraryUserId: userId },
                    lock: { mode: "pessimistic_write" },
                });
                if (!view) {
                    throw new HttpException(
                        "Saved view not found.",
                        HttpStatus.NOT_FOUND,
                    );
                }

                if (dto.isDefault === true) {
                    await repository.update(
                        { libraryUserId: userId, isDefault: true },
                        { isDefault: false },
                    );
                }

                const { name, query, showInSidebar, isDefault } = dto;
                return repository.save(
                    repository.merge(view, {
                        name,
                        query,
                        showInSidebar,
                        isDefault,
                    }),
                );
            },
        );
    }

    async delete(userId: string, viewId: string): Promise<void> {
        const result = await this.libraryViewRepository.delete({
            id: viewId,
            libraryUserId: userId,
        });
        if (!result.affected) {
            throw new HttpException(
                "Saved view not found.",
                HttpStatus.NOT_FOUND,
            );
        }
    }

    async saveOrder(
        userId: string,
        dto: UpdateLibraryViewOrderDto,
    ): Promise<void> {
        await this.libraryViewRepository.manager.transaction(
            async (manager) => {
                const repository = manager.getRepository(LibraryView);
                const views = await repository.find({
                    where: { libraryUserId: userId },
                    lock: { mode: "pessimistic_write" },
                });
                const currentIds = new Set(views.map((view) => view.id));
                const isSameViewSet =
                    new Set(dto.viewIds).size === dto.viewIds.length &&
                    currentIds.size === dto.viewIds.length &&
                    dto.viewIds.every((id) => currentIds.has(id));
                if (!isSameViewSet) {
                    throw new HttpException(
                        "The order must contain every saved view exactly once.",
                        HttpStatus.CONFLICT,
                    );
                }

                const positionById = new Map(
                    dto.viewIds.map((id, index) => [id, index]),
                );
                for (const view of views) {
                    view.position = positionById.get(view.id)!;
                }
                await repository.save(views);
            },
        );
    }
}
