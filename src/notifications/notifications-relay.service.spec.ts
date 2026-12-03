import { NotificationsRelayService } from "./notifications-relay.service";

describe("NotificationsRelayService.claimDueRows idle fast-path", () => {
    it("skips opening a write transaction when the covering-index probe finds no due rows", async () => {
        const dataSource = {
            query: jest.fn().mockResolvedValue([{ hasDue: 0 }]),
            transaction: jest.fn(),
        };
        const service = new NotificationsRelayService(
            dataSource as any,
            {} as any,
            {} as any,
        );

        const claimed = await service.claimDueRows();

        expect(claimed).toEqual([]);
        expect(dataSource.query).toHaveBeenCalledTimes(1);
        expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it("enters the locking transaction when the probe reports due rows", async () => {
        const manager = {
            query: jest.fn().mockResolvedValue([]),
        };
        const dataSource = {
            query: jest.fn().mockResolvedValue([{ hasDue: 1 }]),
            transaction: jest.fn(async (work) => work(manager)),
        };
        const service = new NotificationsRelayService(
            dataSource as any,
            {} as any,
            {} as any,
        );

        const claimed = await service.claimDueRows();

        expect(claimed).toEqual([]);
        expect(dataSource.transaction).toHaveBeenCalledTimes(1);
        expect(manager.query).toHaveBeenCalledTimes(1);
    });
});
