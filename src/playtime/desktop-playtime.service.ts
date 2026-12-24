import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";
import { Transactional } from "typeorm-transactional";
import { GamePlatform } from "../game/game-repository/entities/game-platform.entity";
import { Game } from "../game/game-repository/entities/game.entity";
import { Profile } from "../profile/entities/profile.entity";
import {
    DesktopPlaytimeCounterDto,
    DesktopPlaytimeStatus,
    FindDesktopPlaytimeResponseDto,
    SubmitDesktopPlaytimeDto,
    SubmitDesktopPlaytimeResponseDto,
} from "./dto/desktop-playtime.dto";
import { UserPlaytimeStreamState } from "./entity/user-playtime-stream-state.entity";
import type {
    ImportedUserPlaytime,
    PlaytimeStreamObservation,
} from "./playtime-streams";
import { UserPlaytimeSource } from "./playtime.constants";
import { PlaytimeService } from "./playtime.service";

type Counter = Pick<
    DesktopPlaytimeCounterDto,
    | "gameId"
    | "platformId"
    | "totalPlaytimeSeconds"
    | "firstPlayedDate"
    | "lastPlayedDate"
>;

const source = UserPlaytimeSource.DESKTOP;
/** Neither id may contain it, so both can be read back. */
const SEPARATOR = ":";

const seriesKey = (counter: Pick<Counter, "gameId" | "platformId">) =>
    `${Number(counter.gameId)}:${Number(counter.platformId)}`;

const toObservation = (
    streamKey: string,
    counter: Counter,
): PlaytimeStreamObservation => {
    const values = {
        platformId: Number(counter.platformId),
        totalPlaytimeSeconds: Number(counter.totalPlaytimeSeconds),
        firstPlayedDate: counter.firstPlayedDate ?? null,
        lastPlayedDate: counter.lastPlayedDate ?? null,
    };
    return {
        streamKey,
        gameId: Number(counter.gameId),
        ...values,
        aliases: [{ aliasKey: "device", ...values }],
    };
};

/**
 * Time that GameNode Desktop measured itself, for games whose store has no
 * counter. Every local game of every installation is its own playtime stream, so
 * two PCs add up, and a correction or a new match moves only its own stream.
 */
@Injectable()
export class DesktopPlaytimeService {
    constructor(
        @InjectRepository(UserPlaytimeStreamState)
        private readonly streamRepository: Repository<UserPlaytimeStreamState>,
        private readonly playtimeService: PlaytimeService,
    ) {}

    async find(userId: string): Promise<FindDesktopPlaytimeResponseDto> {
        const streams = await this.streamRepository.find({
            where: { profileUserId: userId, source },
            order: { id: "ASC" },
        });
        return {
            counters: streams.map((stream) => {
                const [deviceId, key] = stream.streamKey.split(SEPARATOR);
                return {
                    deviceId,
                    key,
                    gameId: Number(stream.gameId),
                    platformId: Number(stream.platformId),
                    totalPlaytimeSeconds: Number(stream.totalPlaytimeSeconds),
                    firstPlayedDate: stream.firstPlayedDate,
                    lastPlayedDate: stream.lastPlayedDate,
                };
            }),
        };
    }

    @Transactional()
    async submit(
        userId: string,
        dto: SubmitDesktopPlaytimeDto,
    ): Promise<SubmitDesktopPlaytimeResponseDto> {
        const manager = this.streamRepository.manager;
        // Two devices of one user rewrite the same game total: one after the other.
        await manager.getRepository(Profile).findOneOrFail({
            select: { userId: true },
            where: { userId },
            lock: { mode: "pessimistic_write" },
        });

        const active = dto.counters.filter(
            (counter) => counter.totalPlaytimeSeconds > 0,
        );
        const existingIds = async (
            entity: typeof Game | typeof GamePlatform,
            ids: number[],
        ) =>
            new Set(
                (
                    await manager.getRepository<{ id: number }>(entity).find({
                        select: { id: true },
                        where: { id: In([...new Set(ids)]) },
                    })
                ).map((row) => Number(row.id)),
            );
        const games = await existingIds(
            Game,
            active.map((counter) => counter.gameId),
        );
        const platforms = await existingIds(
            GamePlatform,
            active.map((counter) => counter.platformId),
        );
        const statusOf = (counter: DesktopPlaytimeCounterDto) => {
            // A withdrawal must also work after its game left the catalog.
            if (counter.totalPlaytimeSeconds === 0)
                return DesktopPlaytimeStatus.ACCEPTED;
            if (!games.has(counter.gameId))
                return DesktopPlaytimeStatus.UNKNOWN_GAME;
            if (!platforms.has(counter.platformId))
                return DesktopPlaytimeStatus.UNKNOWN_PLATFORM;
            return DesktopPlaytimeStatus.ACCEPTED;
        };
        const results = dto.counters.map((counter) => ({
            key: counter.key,
            status: statusOf(counter),
        }));

        const stored = await this.streamRepository.findBy({
            profileUserId: userId,
            source,
        });
        const final = new Map<string, Counter>(
            stored.map((stream) => [stream.streamKey, stream]),
        );
        const touched = new Set<string>();
        const withdrawn: string[] = [];
        dto.counters.forEach((counter, index) => {
            if (results[index].status !== DesktopPlaytimeStatus.ACCEPTED)
                return;
            const streamKey = `${dto.deviceId}${SEPARATOR}${counter.key}`;
            const previous = final.get(streamKey);
            if (previous) touched.add(seriesKey(previous));
            if (counter.totalPlaytimeSeconds > 0) {
                final.set(streamKey, counter);
                touched.add(seriesKey(counter));
            } else if (previous) {
                final.delete(streamKey);
                withdrawn.push(streamKey);
            }
        });
        // shortcut: a withdrawn stream is forgotten, so one that returns on another game starts a new first observation there; keep its state if that inflates periods.
        if (withdrawn.length > 0)
            await this.streamRepository.delete({
                profileUserId: userId,
                source,
                streamKey: In(withdrawn),
            });

        // An import states every stream of the games it names, so the streams of
        // the other devices on these games go along unchanged.
        const imports = new Map<string, ImportedUserPlaytime>();
        for (const [streamKey, counter] of final) {
            const key = seriesKey(counter);
            if (!touched.has(key)) continue;
            const observation = toObservation(streamKey, counter);
            const input = imports.get(key);
            if (input) {
                input.streams!.push(observation);
                continue;
            }
            imports.set(key, {
                profileUserId: userId,
                source,
                gameId: observation.gameId,
                platformId: observation.platformId,
                totalPlaytimeSeconds: observation.totalPlaytimeSeconds,
                recentPlaytimeSeconds: undefined,
                totalPlayCount: undefined,
                firstPlayedDate: undefined,
                lastPlayedDate: undefined,
                streams: [observation],
            });
        }
        const rows = await this.playtimeService.findForImport(
            userId,
            source,
            [...touched].map((key) => Number(key.split(":")[0])),
        );
        const emptied = [...touched]
            .filter((key) => !imports.has(key))
            .flatMap((key) => rows.get(key)?.id ?? []);
        await this.playtimeService.saveImported([...imports.values()], rows);
        await this.playtimeService.deleteCurrent(userId, emptied);
        return { results };
    }
}
