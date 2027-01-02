const test = require('node:test');
const assert = require('node:assert/strict');
const {
    createGraphComponents,
    createGraphResponse,
    createOverviewEmbed,
    getGridlineTimestamps,
    getRollingAverageSamples
} = require('../scripts/engagement');

test('engagement overview formats sample totals and includes all species', () => {
    const species = Array.from({ length: 24 }, (_, index) => ({
        species: `Dinosaur ${index + 1}`,
        average_share: index + 0.5,
        average_peak_minute: 500
    }));
    const embed = createOverviewEmbed({
        sample_count: 16,
        started_at: '2027-01-01T00:00:00.000Z',
        species
    }).toJSON();

    assert.match(embed.description, /Total Samples in dataset: `16`/);
    assert.equal(embed.fields[0].value.split('\n').length, species.length);
    assert.match(embed.fields[0].value, /Dinosaur 24: \*\*23\.5%\*\*/);
    assert.equal(embed.fields[1].value.split('\n').length, species.length);
    assert.match(embed.fields[1].value, /Dinosaur 24: 08:20 UTC/);
    assert.match(embed.description, /average time of each species' daily population maximum/);
});

test('population peak times are displayed in ascending UTC order', () => {
    const embed = createOverviewEmbed({
        sample_count: 4,
        started_at: '2027-01-01T00:00:00.000Z',
        species: [
            { species: 'Baryonyx', average_share: 1, average_peak_minute: 18 * 60 },
            { species: 'Deinosuchus', average_share: 1, average_peak_minute: 22 * 60 + 39 },
            { species: 'Omniraptor', average_share: 1, average_peak_minute: 15 * 60 },
            { species: 'Allosaurus', average_share: 1, average_peak_minute: 17 * 60 }
        ]
    }).toJSON();

    assert.deepEqual(embed.fields[1].value.split('\n'), [
        'Omniraptor: 15:00 UTC',
        'Allosaurus: 17:00 UTC',
        'Baryonyx: 18:00 UTC',
        'Deinosuchus: 22:39 UTC'
    ]);
});

test('engagement graph gridlines follow the selected UTC calendar interval', () => {
    const dayTicks = getGridlineTimestamps(
        '1d',
        new Date('2027-01-01T01:30:00.000Z'),
        new Date('2027-01-01T07:30:00.000Z')
    );
    assert.equal(dayTicks.length, 6);
    assert.ok(dayTicks.every(timestamp => timestamp % (60 * 60 * 1000) === 0));

    for (const period of ['1w', '2w']) {
        const dailyTicks = getGridlineTimestamps(
            period,
            new Date('2027-01-01T12:00:00.000Z'),
            new Date('2027-01-08T12:00:00.000Z')
        );
        assert.equal(dailyTicks.length, 7);
        assert.ok(dailyTicks.every(timestamp => {
            const date = new Date(timestamp);
            return date.getUTCHours() === 0 && date.getUTCMinutes() === 0;
        }));
    }

    for (const period of ['1m', '1q', '2q', '3q', '1y']) {
        const weeklyTicks = getGridlineTimestamps(
            period,
            new Date('2027-01-01T00:00:00.000Z'),
            new Date('2027-01-31T23:59:00.000Z')
        );
        assert.ok(weeklyTicks.length > 0);
        assert.ok(weeklyTicks.every(timestamp => {
            const date = new Date(timestamp);
            return date.getUTCDay() === 1
                && date.getUTCHours() === 0
                && date.getUTCMinutes() === 0;
        }));
    }
});

test('24-hour rolling averages exclude samples outside the trailing window', () => {
    const samples = [
        { sampled_at: '2027-01-01T00:00:00.000Z', player_count: 10 },
        { sampled_at: '2027-01-01T12:00:00.000Z', player_count: 20 },
        { sampled_at: '2027-01-02T00:00:00.000Z', player_count: 30 },
        { sampled_at: '2027-01-02T01:00:00.000Z', player_count: 40 }
    ];

    assert.deepEqual(
        getRollingAverageSamples(
            samples,
            new Date('2027-01-02T00:00:00.000Z'),
            new Date('2027-01-02T01:00:00.000Z')
        ),
        [
            { sampled_at: '2027-01-02T00:00:00.000Z', player_count: 25 },
            { sampled_at: '2027-01-02T01:00:00.000Z', player_count: 30 }
        ]
    );
});

test('total population is selectable and graphs it with period guide descriptions', async () => {
    const selector = createGraphComponents('total', '1w', ['Allosaurus'])
        .map(row => row.toJSON())[0].components[0];
    assert.deepEqual(
        selector.options.map(option => option.value),
        ['Allosaurus', 'total']
    );
    assert.equal(selector.options[1].default, true);

    let query;
    const response = await createGraphResponse({
        async getEngagementSpecies() {
            return ['Allosaurus'];
        },
        async getLatestEngagementSampleTimestamp() {
            return '2027-01-10T12:00:00.000Z';
        },
        async getEngagementGraphData(species, since, until) {
            query = { species, since, until };
            return [
                { sampled_at: '2027-01-10T11:00:00.000Z', player_count: 120 },
                { sampled_at: '2027-01-10T12:00:00.000Z', player_count: 130 }
            ];
        }
    }, 'total', '1w');
    const embed = response.embeds[0].toJSON();

    assert.equal(query.species, 'total');
    assert.equal(query.since, '2027-01-02T12:00:00.000Z');
    assert.equal(query.until, '2027-01-10T12:00:00.000Z');
    assert.equal(embed.title, 'Total Population - 1 Week');
    assert.match(embed.description, /Yellow: 24h rolling average/);
    assert.match(embed.description, /Vertical lines: daily at 00:00 UTC/);
});
