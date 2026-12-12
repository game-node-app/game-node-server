import { HttpException, HttpStatus, Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Library } from "./entities/library.entity";
import { Repository } from "typeorm";
import { LibraryAccessService } from "./library-access.service";
import type { FindOptionsRelations } from "typeorm";

@Injectable()
export class LibrariesService {
    constructor(
        @InjectRepository(Library)
        private libraryRepository: Repository<Library>,
        private readonly libraryAccessService: LibraryAccessService,
    ) {}

    /**
     * The calling user is guaranteed to be the owner of the library by the session at the controller user-level.
     *
     * This method should not be called from a controller. Use findOneByIdWithPermissions instead.
     * @param userId
     * @param relations
     */
    async findOneById(
        userId: string,
        relations?: FindOptionsRelations<Library>,
    ): Promise<Library | null> {
        const library = await this.libraryRepository.findOne({
            where: {
                userId,
            },
            relations: relations,
        });

        return library;
    }

    async findOneByIdOrFail(
        userId: string,
        relations?: FindOptionsRelations<Library>,
    ) {
        const library = await this.findOneById(userId, relations);
        if (!library) {
            throw new HttpException(
                "No library found for the given ID.",
                HttpStatus.NOT_FOUND,
            );
        }
        return library;
    }

    /**
     * Returns a Library with content that is accessible to the user: non-owners only get public
     * collections, and none when the library itself is hidden.
     *
     * If trying to get a user's own library, internally, prefer the findOneById method.
     * @param userId
     * @param targetUserId
     */
    async findOneByIdWithPermissions(
        userId: string | undefined,
        targetUserId: string,
    ) {
        const library = await this.findOneById(targetUserId, {
            collections: {
                library: true,
            },
        });

        if (!library) {
            throw new HttpException("Library not found.", HttpStatus.NOT_FOUND);
        }

        const access = await this.libraryAccessService.resolve(
            userId,
            targetUserId,
        );
        if (library.collections) {
            library.collections = library.collections.filter((collection) => {
                return (
                    collection.libraryUserId === userId ||
                    (collection.isPublic && access.canViewLibrary)
                );
            });
        }

        return library;
    }

    public async findAllLibraries() {
        return this.libraryRepository.find();
    }

    async create(userId: string) {
        const possibleLibrary = await this.libraryRepository.findOneBy({
            userId: userId,
        });

        if (possibleLibrary) {
            throw new HttpException(
                "User already has a library.",
                HttpStatus.BAD_REQUEST,
            );
        }

        const createdLibrary = this.libraryRepository.create({
            userId: userId,
        });
        try {
            await this.libraryRepository.save(createdLibrary);
        } catch (e) {
            throw new HttpException(e, 500);
        }
    }

    async deleteByUserId(userId: string) {
        const possibleLibrary = await this.libraryRepository.findOneBy({
            userId: userId,
        });

        if (!possibleLibrary) {
            throw new HttpException(
                "User does not have a library.",
                HttpStatus.BAD_REQUEST,
            );
        }

        await this.libraryRepository.delete({
            userId: userId,
        });
    }
}
