const test = require('node:test');
const assert = require('node:assert/strict');
const { startScheduledRefresh } = require('../utils/nerf_api');

test('scheduled refresh publishes only after all database updates finish', async () => {
    const originalFetch = global.fetch;
    let savedLeaderboards = 0;
    let savedPopulation = false;
    let resolvePublished;
    const published = new Promise(resolve => { resolvePublished = resolve; });
    let stateAtPublish;

    global.fetch = async input => ({
        ok: true,
        async json() {
            if (new URL(input).pathname === '/api/population-control') {
                return { total: 0, populations: [] };
            }
            return { success: true, leaderboard: [] };
        }
    });

    const database = {
        async replaceLeaderboard() {
            savedLeaderboards++;
            return 0;
        },
        async saveEngagementSample() {
            savedPopulation = true;
        }
    };
    const stop = startScheduledRefresh(database, {
        onRefresh: async () => {
            stateAtPublish = { savedLeaderboards, savedPopulation };
            resolvePublished();
        }
    });

    try {
        await published;
        assert.deepEqual(stateAtPublish, { savedLeaderboards: 12, savedPopulation: true });
    } finally {
        stop();
        global.fetch = originalFetch;
    }
});
