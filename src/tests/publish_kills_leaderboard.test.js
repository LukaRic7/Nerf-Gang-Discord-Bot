const test = require('node:test');
const assert = require('node:assert/strict');
const {
    createLeaderboardEmbed,
    formatRows,
    formatPlaytime,
    getPeriodStartMs,
    LEADERBOARDS,
    publishAllWithClient,
    rankRows
} = require('../scripts/publish_leaderboards');

test('kills leaderboard includes database ranks without displaying K/D', () => {
    const value = formatRows([
        { rank: 3, name: 'ManSwine', kills: 42123 },
        { rank: 12, name: 'Luka Jacobsen', kills: 3 }
    ], LEADERBOARDS.kills.fields[0]);

    assert.match(value, /\*\*#1\*\* \(#3\) - \*\*ManSwine\*\* • 42,123 kills/);
    assert.match(value, /\*\*#2\*\* \(#12\) - \*\*Luka Jacobsen\*\* • 3 kills/);
    assert.doesNotMatch(value, /kdr|K\/D/i);
    assert.doesNotMatch(value, /```/);
});

test('leaderboard embed shows source update timestamps and only database-linked guild members', async () => {
    const allTimeUpdatedAt = '2027-01-01T06:45:54.570Z';
    const monthlyUpdatedAt = '2027-01-01T06:45:57.917Z';
    const guild = { id: 'guild' };
    const guildMembers = new Map([
        ['guild-player', { id: 'guild-player', displayName: 'Guild Player' }],
        ['guild-only-player', { id: 'guild-only-player', displayName: 'Not In Database' }]
    ]);
    const embed = await createLeaderboardEmbed(guild, {
        rows: {
            kills_alltime: [
                {
                    resolved_discord_id: 'guild-player',
                    rank: 4,
                    kills: 120
                }
            ],
            kills_monthly: [
                {
                    resolved_discord_id: 'guild-player',
                    rank: 7,
                    kills: 30
                }
            ]
        },
        thresholds: {
            kills_alltime: { kills: 500 },
            kills_monthly: { kills: 250 }
        },
        statuses: {
            kills_alltime: allTimeUpdatedAt,
            kills_monthly: monthlyUpdatedAt
        }
    }, 'kills', guildMembers);

    const data = embed.toJSON();
    assert.equal(data.timestamp, monthlyUpdatedAt);
    assert.equal(
        data.footer.text,
        'All-time updated: 06:45 UTC • Monthly updated: 06:45 UTC'
    );
    assert.doesNotMatch(data.footer.text, /DB age/i);
    assert.match(data.fields[0].value, /Guild Player.*120 kills/);
    assert.match(
        data.fields[0].value,
        /Reach at least 500 kills to be on the leaderboard\./
    );
    assert.doesNotMatch(data.fields[0].value, /Not In Database/);
});

test('database refresh time gates stale weekly and monthly snapshots', () => {
    const monthlyField = LEADERBOARDS.kills.fields[1];
    const monthlyNow = Date.parse('2026-03-15T12:00:00Z');
    const marchStart = getPeriodStartMs('monthly', monthlyNow);
    const members = new Map([['member', { name: 'Member', rank: 1, kills: 50 }]]);

    assert.equal(rankRows(
        members,
        monthlyField,
        new Date(marchStart - 1).toISOString(),
        monthlyNow
    ).length, 0);
    assert.equal(rankRows(
        members,
        monthlyField,
        new Date(marchStart).toISOString(),
        monthlyNow
    ).length, 1);
});

test('all configured leaderboard boards use the database snapshots', () => {
    assert.deepEqual(
        Object.keys(LEADERBOARDS),
        ['kills', 'kd', 'nesting', 'playtime', 'survival', 'wealth']
    );
    assert.deepEqual(
        LEADERBOARDS.wealth.fields.map(field => field.sourceKey),
        ['bones', 'meat']
    );
    assert.deepEqual(
        LEADERBOARDS.kills.fields.map(field => field.sourceKey),
        ['kills_alltime', 'kills_monthly']
    );
    assert.deepEqual(
        LEADERBOARDS.kd.fields.map(field => field.sourceKey),
        ['kd_alltime', 'kd_monthly']
    );
    assert.deepEqual(
        LEADERBOARDS.survival.fields.map(field => field.sourceKey),
        ['survival_alltime', 'survival_weekly']
    );
    assert.equal(LEADERBOARDS.kd.color, 0x9b59b6);
    assert.equal(LEADERBOARDS.survival.color, 0x20c997);
});

test('publishing requires the renamed environment variables, not the old channel name', async () => {
    const previousGuildId = process.env.GUILD_ID;
    const previousLeaderboardChannelId = process.env.LEADERBOARD_CHANNEL_ID;
    const previousChannelId = process.env.CHANNEL_ID;
    try {
        delete process.env.GUILD_ID;
        delete process.env.LEADERBOARD_CHANNEL_ID;
        process.env.CHANNEL_ID = 'old-channel-id';
        await assert.rejects(
            publishAllWithClient({}),
            /Missing GUILD_ID environment variable/
        );

        process.env.GUILD_ID = 'guild-id';
        await assert.rejects(
            publishAllWithClient({}),
            /Missing LEADERBOARD_CHANNEL_ID environment variable/
        );
    } finally {
        if (previousGuildId === undefined) delete process.env.GUILD_ID;
        else process.env.GUILD_ID = previousGuildId;
        if (previousLeaderboardChannelId === undefined) {
            delete process.env.LEADERBOARD_CHANNEL_ID;
        } else {
            process.env.LEADERBOARD_CHANNEL_ID = previousLeaderboardChannelId;
        }
        if (previousChannelId === undefined) delete process.env.CHANNEL_ID;
        else process.env.CHANNEL_ID = previousChannelId;
    }
});

test('playtime rounds API fractional minutes for display', () => {
    assert.equal(formatPlaytime(125), '2h 5m');
    assert.equal(formatPlaytime(45), '45m');
    assert.equal(formatPlaytime(4006.499999998591), '66h 46m');
});

test('nesting rows include the baby count from the API', () => {
    const value = formatRows([
        { name: 'Nester', rank: 3, points: 50, babies: 30 },
        { name: 'Another Nester', rank: 8, points: 20, babies: 12 }
    ], LEADERBOARDS.nesting.fields[0]);

    assert.match(value, /50 points \(30 babies\)/);
    assert.match(value, /20 points \(12 babies\)/);
});

test('leaderboard fields under ten rows show the rank-500 threshold', () => {
    const field = LEADERBOARDS.nesting.fields[0];
    const rows = [
        { name: 'Ginger', rank: 21, points: 5200, babies: 2742 },
        { name: 'Popel', rank: 53, points: 2743, babies: 1149 },
        { name: 'Victorine', rank: 91, points: 2039, babies: 646 },
        { name: 'Kathi', rank: 125, points: 1592, babies: 698 },
        { name: 'Luka Jacobsen', rank: 133, points: 1499, babies: 730 },
        { name: 'Mr.FoX!', rank: 166, points: 1269, babies: 374 }
    ];

    const value = formatRows(rows, field, { points: 1109 });

    assert.match(value, /Reach at least 1,109 points to be on the leaderboard\./);
    assert.equal(
        formatRows([...rows, ...rows.slice(0, 4)], field, { points: 1109 })
            .includes('Reach at least'),
        false
    );
    assert.equal(formatRows(rows, field).includes('Reach at least'), false);
});

test('K/D and survival leaderboard rows format ratios, duration, and dinosaur', () => {
    const kd = formatRows([
        { name: 'K/D Player', rank: 2, kd: 4.285 }
    ], LEADERBOARDS.kd.fields[0]);
    const survival = formatRows([
        {
            name: 'Survivor',
            rank: 5,
            survival_minutes: 303,
            dino_type: 'Tyrannosaurus'
        }
    ], LEADERBOARDS.survival.fields[0]);

    assert.match(kd, /4\.29 K\/D/);
    assert.match(survival, /5h 3m \(Tyrannosaurus\)/);
});
