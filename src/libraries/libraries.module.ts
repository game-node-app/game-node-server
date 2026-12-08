import { Module } from "@nestjs/common";
import { LibrariesService } from "./libraries.service";
import { LibrariesController } from "./libraries.controller";
import { LibraryViewsController } from "./library-views.controller";
import { LibraryViewsService } from "./library-views.service";
import { TypeOrmModule } from "@nestjs/typeorm";
import { Library } from "./entities/library.entity";
import { LibraryView } from "./entities/library-view.entity";
import { Profile } from "../profile/entities/profile.entity";
import { UserFollow } from "../follow/entity/user-follow.entity";
import { LibraryAccessService } from "./library-access.service";
import { CollectionEntry } from "../collections/collections-entries/entities/collection-entry.entity";

// TODO: Rename this module to the singular form
@Module({
    imports: [
        TypeOrmModule.forFeature([
            Library,
            LibraryView,
            Profile,
            UserFollow,
            CollectionEntry,
        ]),
    ],
    // LibraryViewsController must come first: GET /libraries/views has to match
    // before LibrariesController's GET /libraries/:id.
    controllers: [LibraryViewsController, LibrariesController],
    providers: [LibrariesService, LibraryAccessService, LibraryViewsService],
    exports: [LibrariesService, LibraryAccessService],
})
export class LibrariesModule {}
