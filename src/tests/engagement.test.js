const test = require('node:test');
const assert = require('node:assert/strict');
const {
    createOverviewEmbed,
    getGridlineTimestamps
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
    assert.match(embed.fields[1].value, /Dinosaur 24: <t:\d+:t>/);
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
