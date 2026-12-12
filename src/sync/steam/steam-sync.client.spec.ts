import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

// Bun resolves a different axios instance for the steamapi SDK than the one this spec
// patches, so the request interception below cannot observe the SDK's HTTP calls.
const testOutsideBun = process.versions.bun ? test.skip : test;
testOutsideBun(
    "the installed Steam client uses bounded requests and preserves transport failures",
    () => {
        const script = String.raw`
        const assert = require('node:assert/strict');
        const axios = require('axios').default;
        require('./src/sync/player-provider-budget.service').setPlayerProviderBudget({run: (_provider, work) => work()});
        const { SteamSyncService } = require('./src/sync/steam/steam-sync.service');
        const { setCacheManager } = require('./src/utils/cacheable');
        setCacheManager({get: async () => undefined, set: async () => undefined});
        const requests = [];
        let failure;
        let payload = {response: {games: [{appid: 10, playtime_forever: 20}]}};
        axios.get = async (url, config) => {
            requests.push({url, config});
            if (failure) throw failure;
            return {data: payload};
        };
        (async () => {
            const service = new SteamSyncService({get: () => 'fixture-key'});
            for (let i = 0; !service.client && i < 200; i++) await new Promise(r => setTimeout(r, 5));
            assert.ok(service.client, 'Steam SDK initialization failed');
            const games = await service.getAllGames('76561198136665859');
            assert.equal(games[0].game.id, 10);
            assert.equal(requests[0].config.timeout, 30000);
            assert.ok(requests[0].config.signal instanceof AbortSignal);
            assert.equal(requests[0].config.params.key, 'fixture-key');
            assert.equal(requests[0].config.params.steamid, '76561198136665859');
            for (const [method, count] of [['getAllGames', 'game_count'], ['getRecentlyPlayedGames', 'total_count']]) {
                payload = {response: {[count]: 0}};
                assert.deepEqual(await service[method]('76561198136665859'), []);
                payload = {response: {[count]: 0, games: []}};
                assert.deepEqual(await service[method]('76561198136665859'), []);
                for (const response of [{}, {[count]: 1}, {[count]: 0, games: [{appid: 10}]}, {[count]: 0, games: null}, {[count]: 0, error: 'private'}]) {
                    payload = {response};
                    await assert.rejects(service[method]('76561198136665859'));
                }
            }
            payload = {response: {}};
            await assert.rejects(service.getAllGames('76561198136665859'), e => e.outcome === 'unavailable');
            payload = {response: {game_count: 0, total_count: 0}};
            assert.deepEqual(await service.getLibraryGames('76561198136665859'), []);
            payload = {response: {total: 2, publishedfiledetails: [{publishedfileid: '1', consumer_appid: 10, file_url: 'https://images.steamusercontent.com/x.jpg', time_created: 1, visibility: 0}]}};
            const shots = await service.getPublicScreenshots('76561198136665859', 2, 50);
            assert.equal(shots.total, 2);
            assert.equal(shots.items[0].publishedfileid, '1');
            const last = requests[requests.length - 1];
            assert.equal(last.url, 'https://api.steampowered.com/IPublishedFileService/GetUserFiles/v1/');
            assert.equal(last.config.params.filetype, 4);
            assert.equal(last.config.params.appid, 0);
            assert.equal(last.config.params.page, 2);
            assert.equal(last.config.params.numperpage, 50);
            assert.equal(last.config.params.key, 'fixture-key');
            assert.equal(last.config.params.steamid, '76561198136665859');
            assert.equal(last.config.timeout, 30000);
            payload = {response: {}};
            assert.deepEqual(await service.getPublicScreenshots('76561198136665859', 1, 50), {total: 0, items: []});
            payload = {response: {publishedfiledetails: 'nope'}};
            await assert.rejects(service.getPublicScreenshots('76561198136665859', 1, 50), e => e.outcome === 'incomplete');
            failure = {response: {status: 429, headers: {'retry-after': '60'}}};
            await assert.rejects(service.getAllGames('76561198136665859'), e => e.outcome === 'throttled' && e.retryAfterMs === 60000 && e.cause === failure);
            process.stdout.write('ok');
        })().catch(error => { console.error(error); process.exitCode = 1; });
    `;
        expect(
            execFileSync(
                process.execPath,
                // Bun transpiles the required TypeScript itself; no ts-node register hook.
                ["-e", script],
                {
                    cwd: resolve(__dirname, "../../.."),
                    encoding: "utf8",
                    timeout: 15000,
                },
            ),
        ).toBe("ok");
    },
);
