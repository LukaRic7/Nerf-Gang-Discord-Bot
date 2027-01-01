const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const DatabaseManager = require('../utils/database');
const { readLeaderboards } = require('../scripts/publish_leaderboards');

function createEntry(steamId, name, discordId, values) {
    return {
        name_type: 'steam',
        player: {
            steam_id: steamId,
            steam_name: name,
            discord_id: discordId,
            discord_name: discordId ? name : null,
            discord_avatar_url: null
        },
        values
    };
}

test('leaderboard publisher reads kills, K/D, survival, and database refresh times', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nerf-leaderboard-'));
    const databasePath = path.join(directory, 'database.db');
    const previousDatabasePath = process.env.DATABASE_PATH;
    const database = new DatabaseManager(databasePath);

    try {
        await database.init();
        const refreshedAt = '2027-01-01T06:00:00.000Z';
        await database.replaceLeaderboard('kills_alltime', [
            createEntry('steam-linked', 'Linked Player', 'discord-linked', {
                rank: 2,
                kills: 100,
                deaths: 20,
                favorite_dino: 'Allosaurus'
            }),
            createEntry('steam-unlinked', 'Unlinked Player', null, {
                rank: 3,
                kills: 90,
                deaths: 30,
                favorite_dino: 'Troodon'
            })
        ], refreshedAt);
        await database.replaceLeaderboard('kd_alltime', [
            createEntry('steam-linked', 'Linked Player', 'discord-linked', {
                rank: 5,
                kd: 4.75
            })
        ], refreshedAt);
        await database.replaceLeaderboard('survival_alltime', [
            createEntry('steam-linked', 'Linked Player', 'discord-linked', {
                rank: 6,
                survival_minutes: 180,
                dino_type: 'Allosaurus'
            })
        ], refreshedAt);

        process.env.DATABASE_PATH = databasePath;
        const leaderboards = await readLeaderboards();

        assert.equal(leaderboards.statuses.kills_alltime, refreshedAt);
        assert.equal(leaderboards.rows.kills_alltime.length, 1);
        assert.equal(leaderboards.rows.kills_alltime[0].resolved_discord_id, 'discord-linked');
        assert.equal(Object.hasOwn(leaderboards.rows.kills_alltime[0], 'kd_ratio'), false);
        assert.equal(leaderboards.rows.kd_alltime[0].kd, 4.75);
        assert.equal(leaderboards.rows.survival_alltime[0].survival_minutes, 180);
    } finally {
        if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
        else process.env.DATABASE_PATH = previousDatabasePath;
        await database.close();
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test('player matching never links distinct users by username alone', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nerf-player-identity-'));
    const database = new DatabaseManager(path.join(directory, 'database.db'));

    try {
        await database.init();
        const existingId = await database.resolvePlayer(
            createEntry(null, 'Dave', null, {})
        );
        const apiPlayerId = await database.resolvePlayer(
            createEntry('steam-dave', 'Dave', 'discord-dave', {})
        );

        assert.notEqual(apiPlayerId, existingId);
        const players = await database.db.all(`
            SELECT id, steam_id, steam_name, discord_id, discord_name
            FROM players
            ORDER BY id
        `);
        assert.equal(players.length, 2);
        assert.deepEqual(players[0], {
            id: existingId,
            steam_id: null,
            steam_name: 'Dave',
            discord_id: null,
            discord_name: null
        });
        assert.deepEqual(players[1], {
            id: apiPlayerId,
            steam_id: 'steam-dave',
            steam_name: 'Dave',
            discord_id: 'discord-dave',
            discord_name: 'Dave'
        });
    } finally {
        await database.close();
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test('records lookup, summary, profiles, and note deletion stay scoped to the selected player', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nerf-records-'));
    const database = new DatabaseManager(path.join(directory, 'database.db'));

    try {
        await database.init();
        const firstPlayerId = await database.resolvePlayer(
            createEntry('steam-dave-1', 'Dave', 'discord-dave-1', {})
        );
        const secondPlayerId = await database.resolvePlayer(
            createEntry('steam-dave-2', 'Dave', 'discord-dave-2', {})
        );
        await database.replaceLeaderboard('kills_alltime', [
            createEntry('steam-dave-1', 'Dave', 'discord-dave-1', {
                rank: 1,
                kills: 42,
                deaths: 0,
                favorite_dino: 'Allosaurus'
            })
        ], '2027-01-01T06:00:00.000Z');

        const positiveNoteId = await database.addNote({
            authorDiscordId: 'writer-1',
            authorDisplayName: 'Writer Display',
            authorUsername: 'writer',
            playerId: firstPlayerId,
            message: 'Helpful player',
            isPositive: true
        });
        const negativeNoteId = await database.addNote({
            authorDiscordId: 'writer-2',
            authorDisplayName: null,
            authorUsername: 'writer-two',
            playerId: secondPlayerId,
            message: 'Repeated team killing',
            isPositive: false
        });

        const matches = await database.searchPlayers({ steamName: 'dAvE' });
        assert.equal(matches.length, 2);
        assert.deepEqual(matches.map(player => player.note_count), [1, 1]);
        assert.equal(
            (await database.searchPlayers({ discordId: 'DISCORD-DAVE-1' }))[0].id,
            firstPlayerId
        );

        const summary = await database.getRecordsSummary();
        assert.equal(summary.player_count, 2);
        assert.equal(summary.positive_note_count, 1);
        assert.equal(summary.negative_note_count, 1);
        assert.equal(summary.lastNoteAuthor.discord_username, 'writer-two');

        const profile = await database.getPlayerProfile(firstPlayerId);
        assert.equal(profile.notes.length, 1);
        assert.equal(profile.notes[0].id, positiveNoteId);
        assert.deepEqual(profile.leaderboards.map(standing => standing.label), ['Kills — All-time']);
        assert.equal(profile.leaderboards[0].rank, 1);

        assert.equal(await database.deleteNote(negativeNoteId, 'writer-2', false, firstPlayerId), false);
        assert.equal(await database.deleteNote(negativeNoteId, 'writer-3', false, secondPlayerId), false);
        assert.equal(await database.deleteNote(negativeNoteId, 'writer-2', false, secondPlayerId), true);
        assert.equal(await database.deleteNote(positiveNoteId, 'moderator', true, firstPlayerId), true);
        const emptySummary = await database.getRecordsSummary();
        assert.equal(emptySummary.positive_note_count, 0);
        assert.equal(emptySummary.negative_note_count, 0);
    } finally {
        await database.close();
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test('records-created usernames never link by name, while explicit IDs allow API enrichment', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nerf-records-identity-'));
    const database = new DatabaseManager(path.join(directory, 'database.db'));

    try {
        await database.init();
        const nameOnlyId = await database.createPlayerFromRecords({
            steamName: 'Dave',
            steamId: '',
            discordName: '',
            discordId: ''
        });
        const apiDaveId = await database.resolvePlayer(
            createEntry('steam-dave-api', 'Dave', 'discord-dave-api', {})
        );

        assert.notEqual(apiDaveId, nameOnlyId);
        const nameOnlyPlayer = await database.db.get(
            'SELECT steam_id, steam_name, discord_id FROM players WHERE id = ?',
            [nameOnlyId]
        );
        assert.deepEqual(nameOnlyPlayer, {
            steam_id: null,
            steam_name: 'Dave',
            discord_id: null
        });

        const idOnlyId = await database.createPlayerFromRecords({
            steamName: '',
            steamId: 'steam-future',
            discordName: '',
            discordId: ''
        });
        const enrichedId = await database.resolvePlayer(
            createEntry('steam-future', 'Future Name', 'discord-future', {})
        );
        assert.equal(enrichedId, idOnlyId);
        const enrichedPlayer = await database.db.get(
            'SELECT steam_name, discord_id, discord_name FROM players WHERE id = ?',
            [idOnlyId]
        );
        assert.deepEqual(enrichedPlayer, {
            steam_name: 'Future Name',
            discord_id: 'discord-future',
            discord_name: 'Future Name'
        });
    } finally {
        await database.close();
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test('engagement overview averages shares across missing species and returns graph samples', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nerf-engagement-'));
    const database = new DatabaseManager(path.join(directory, 'database.db'));

    try {
        await database.init();
        await database.saveEngagementSample({
            total: 100,
            populations: [{ species: 'Allosaurus', count: 20 }]
        }, '2027-01-01T23:00:00.000Z');
        await database.saveEngagementSample({
            total: 100,
            populations: [{ species: 'Allosaurus', count: 20 }]
        }, '2027-01-02T01:00:00.000Z');
        await database.saveEngagementSample({
            total: 100,
            populations: [{ species: 'Baryonyx', count: 10 }]
        }, '2027-01-02T02:00:00.000Z');

        const overview = await database.getEngagementOverview();
        assert.equal(overview.sample_count, 3);
        assert.equal(overview.started_at, '2027-01-01T23:00:00.000Z');
        assert.deepEqual(overview.species[0], {
            species: 'Allosaurus',
            average_share: 40 / 3,
            average_peak_minute: 0
        });
        assert.deepEqual(await database.getEngagementSpecies(), ['Allosaurus', 'Baryonyx']);

        const graphData = await database.getEngagementGraphData(
            'Allosaurus',
            '2027-01-01T23:00:00.000Z',
            '2027-01-02T02:00:00.000Z'
        );
        assert.deepEqual(graphData.map(sample => sample.player_count), [20, 20, 0]);
        assert.equal(
            await database.getLatestEngagementSampleTimestamp(),
            '2027-01-02T02:00:00.000Z'
        );
    } finally {
        await database.close();
        fs.rmSync(directory, { recursive: true, force: true });
    }
});
