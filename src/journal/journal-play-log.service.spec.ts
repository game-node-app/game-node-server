import { ForbiddenException } from "@nestjs/common";
import { JournalPlayLogService } from "./journal-play-log.service";
import { CollectionEntry } from "../collections/collections-entries/entities/collection-entry.entity";

function entry(fields: Partial<CollectionEntry>): CollectionEntry {
    return Object.assign(new CollectionEntry(), {
        ownedPlatforms: [],
        ...fields,
    });
}

function fixture(collectionEntry: CollectionEntry) {
    const collectionsEntries = {
        findOneByUserIdAndGameIdOrFail: jest
            .fn()
            .mockResolvedValue(collectionEntry),
        findOneByUserIdAndGameIdForViewer: jest
            .fn()
            .mockResolvedValue(collectionEntry),
    };
    const service = new JournalPlayLogService(
        collectionsEntries as any,
        { findAllByGameId: jest.fn().mockResolvedValue([]) } as any,
        { findAllObtainedByGameId: jest.fn().mockResolvedValue([]) } as any,
        {} as any,
    );
    return { service, collectionsEntries };
}

test("a visitor gets 403 when the journal is private", async () => {
    const { service } = fixture(
        entry({ gameId: 7, libraryUserId: "owner", isJournalPrivate: true }),
    );

    await expect(
        service.getPlaylog("owner", 7, "visitor"),
    ).rejects.toBeInstanceOf(ForbiddenException);
});

test("the owner still sees their private journal", async () => {
    const { service, collectionsEntries } = fixture(
        entry({ gameId: 7, libraryUserId: "owner", isJournalPrivate: true }),
    );

    await expect(service.getPlaylog("owner", 7, "owner")).resolves.toEqual([]);
    expect(
        collectionsEntries.findOneByUserIdAndGameIdOrFail,
    ).toHaveBeenCalledWith("owner", 7);
});
