import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { DataSource, Repository } from "typeorm";
import { createNotificationTestDataSource } from "../../test/notifications/notification-test-harness";
import { LibraryView } from "./entities/library-view.entity";
import { LibraryViewsService } from "./library-views.service";
import { AddLibraryViewsAndEntryCreatedIndex1797200000000 } from "../migrations/1797200000000-AddLibraryViewsAndEntryCreatedIndex";

describe("LibraryViewsService (MySQL)", () => {
    let source: DataSource;
    let repository: Repository<LibraryView>;
    let service: LibraryViewsService;

    const owner = randomUUID();
    const other = randomUUID();

    beforeAll(async () => {
        source = await createNotificationTestDataSource();
        repository = source.getRepository(LibraryView);
        service = new LibraryViewsService(repository);

        for (const [index, userId] of [owner, other].entries()) {
            await source.query(
                "INSERT INTO `profile` (`userId`, `username`) VALUES (?, ?)",
                [userId, `lv${index}${randomUUID().slice(0, 6)}`],
            );
            await source.query("INSERT INTO `library` (`userId`) VALUES (?)", [
                userId,
            ]);
        }
    });

    afterAll(async () => {
        if (source?.isInitialized) {
            await source.query(
                "DELETE FROM `library` WHERE `userId` IN (?, ?)",
                [owner, other],
            );
            await source.query(
                "DELETE FROM `profile` WHERE `userId` IN (?, ?)",
                [owner, other],
            );
            await source.destroy();
        }
    });

    beforeEach(async () => {
        await repository.delete({ libraryUserId: owner });
        await repository.delete({ libraryUserId: other });
    });

    async function listIds(userId = owner) {
        return (await service.findAllByUserId(userId)).map((view) => view.id);
    }

    it("stores the name and query verbatim and lists them", async () => {
        const name = "PC · 10 h ou mais";
        const query =
            "platforms=6&playtimeMinSeconds=36000&layout=table&q=100%25";
        const created = await service.create(owner, {
            name,
            query,
            showInSidebar: true,
            isDefault: true,
        });

        const views = await service.findAllByUserId(owner);

        expect(views).toHaveLength(1);
        expect(views[0]).toMatchObject({
            id: created.id,
            name,
            query,
            showInSidebar: true,
            isDefault: true,
            position: 0,
        });
    });

    it("accepts an 80-character name and a 2,048-character query", async () => {
        const name = "a".repeat(80);
        const query = "q=" + "b".repeat(2046);

        await service.create(owner, { name, query });

        const [view] = await service.findAllByUserId(owner);
        expect(view.name).toBe(name);
        expect(view.query).toBe(query);
    });

    it("rejects the 51st view with 400 and stores nothing", async () => {
        await repository.insert(
            Array.from({ length: 50 }, (_, index) => ({
                id: randomUUID(),
                libraryUserId: owner,
                name: `View ${index}`,
                query: "",
                position: index,
            })),
        );

        await expect(
            service.create(owner, { name: "One too many", query: "" }),
        ).rejects.toMatchObject({ status: 400 });

        expect(
            await repository.count({ where: { libraryUserId: owner } }),
        ).toBe(50);
    });

    it("updates name, query and flags and keeps omitted fields", async () => {
        const view = await service.create(owner, {
            name: "Old",
            query: "layout=table",
            showInSidebar: true,
            isDefault: true,
        });

        const updated = await service.update(owner, view.id, {
            name: "New",
            query: "layout=grid",
            showInSidebar: false,
            isDefault: false,
        });
        expect(updated).toMatchObject({
            id: view.id,
            name: "New",
            query: "layout=grid",
            showInSidebar: false,
            isDefault: false,
        });

        await service.update(owner, view.id, { query: "layout=list" });

        const [stored] = await service.findAllByUserId(owner);
        expect(stored).toMatchObject({
            name: "New",
            query: "layout=list",
            showInSidebar: false,
            isDefault: false,
        });
    });

    it("keeps exactly one default when switching it on create and update", async () => {
        const first = await service.create(owner, {
            name: "Backlog < 10 h",
            query: "",
            isDefault: true,
        });
        const second = await service.create(owner, {
            name: "Para o Steam Deck",
            query: "",
            isDefault: true,
        });

        let views = await service.findAllByUserId(owner);
        expect(
            views.filter((view) => view.isDefault).map((view) => view.id),
        ).toEqual([second.id]);
        expect(views.find((view) => view.id === first.id)?.isDefault).toBe(
            false,
        );

        await service.update(owner, first.id, { isDefault: true });

        views = await service.findAllByUserId(owner);
        expect(
            views.filter((view) => view.isDefault).map((view) => view.id),
        ).toEqual([first.id]);
        expect(views.find((view) => view.id === second.id)?.isDefault).toBe(
            false,
        );
        expect(views.find((view) => view.id === first.id)).toMatchObject({
            name: "Backlog < 10 h",
            query: "",
        });
    });

    it("returns 404 and leaves another user's view unchanged", async () => {
        const view = await service.create(owner, {
            name: "Mine",
            query: "layout=table",
        });
        await service.create(other, { name: "Theirs", query: "" });

        await expect(
            service.update(other, view.id, { name: "Stolen" }),
        ).rejects.toMatchObject({ status: 404 });
        await expect(service.delete(other, view.id)).rejects.toMatchObject({
            status: 404,
        });

        const [stored] = await service.findAllByUserId(owner);
        expect(stored).toMatchObject({ id: view.id, name: "Mine" });
        expect(await service.findAllByUserId(other)).toHaveLength(1);
        expect((await service.findAllByUserId(other))[0].name).toBe("Theirs");
    });

    it("lists in position order, creates last and saves a reversed order", async () => {
        const first = await service.create(owner, { name: "First", query: "" });
        const second = await service.create(owner, {
            name: "Second",
            query: "",
        });
        const third = await service.create(owner, { name: "Third", query: "" });

        expect(await listIds()).toEqual([first.id, second.id, third.id]);

        await service.saveOrder(owner, {
            viewIds: [third.id, second.id, first.id],
        });

        const reordered = await service.findAllByUserId(owner);
        expect(reordered.map((view) => view.id)).toEqual([
            third.id,
            second.id,
            first.id,
        ]);
        expect(reordered.map((view) => view.position)).toEqual([0, 1, 2]);

        const fourth = await service.create(owner, {
            name: "Fourth",
            query: "",
        });
        expect(await listIds()).toEqual([
            third.id,
            second.id,
            first.id,
            fourth.id,
        ]);
    });

    it("rejects an order that is not exactly the user's views with 409", async () => {
        const first = await service.create(owner, { name: "First", query: "" });
        const second = await service.create(owner, {
            name: "Second",
            query: "",
        });
        const third = await service.create(owner, { name: "Third", query: "" });
        await service.saveOrder(owner, {
            viewIds: [third.id, second.id, first.id],
        });

        for (const viewIds of [
            [third.id, first.id],
            [third.id, second.id, first.id, randomUUID()],
            [third.id, first.id, first.id],
        ]) {
            await expect(
                service.saveOrder(owner, { viewIds }),
            ).rejects.toMatchObject({ status: 409 });
        }

        expect(await listIds()).toEqual([third.id, second.id, first.id]);
    });

    it("deletes the owner's view", async () => {
        const view = await service.create(owner, { name: "Mine", query: "" });

        await service.delete(owner, view.id);

        expect(await repository.findOneBy({ id: view.id })).toBeNull();
    });

    it("retries the migration after a partial failure instead of failing on existing objects", async () => {
        const runner = source.createQueryRunner();
        try {
            const migration =
                new AddLibraryViewsAndEntryCreatedIndex1797200000000();
            // The table and the index already exist (synchronize created them), which is the
            // state a failed earlier run leaves behind.
            await migration.up(runner);
            await migration.up(runner);
        } finally {
            await runner.release();
        }
    });
});
