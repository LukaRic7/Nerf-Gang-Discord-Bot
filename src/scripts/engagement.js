const { createCanvas } = require('@napi-rs/canvas');
const {
    ActionRowBuilder,
    AttachmentBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    MessageFlags,
    StringSelectMenuBuilder
} = require('discord.js');
const {
    readStoredMessageIds,
    storeMessageIds
} = require('../utils/message_ids');

const COMPONENT_PREFIX = 'engagement:';
const SAMPLE_INTERVAL_NOTE = '-# The data is sampled each hour on the minute.';
const SPECIES_POPULATION_LIMITS = Object.freeze({
    Tyrannosaurus: 15,
    Allosaurus: 25,
    Baryonyx: 50,
    Deinosuchus: 25,
    Ceratosaurus: 38,
    Carnotaurus: 38,
    Dilophosaurus: 45,
    Omniraptor: 40,
    Austroraptor: 45,
    Herrerasaurus: 45,
    Troodon: 50,
    Pteranodon: 65,
    Stegosaurus: 40,
    Triceratops: 30,
    Diabloceratops: 44,
    Maiasaura: 38,
    Tenontosaurus: 45,
    Pachycephalosaurus: 50,
    Dryosaurus: 70,
    Hypsilophodon: 70,
    Kentrosaurus: 50,
    Beipiaosaurus: 70,
    Gallimimus: 55,
    Oviraptor: 60
});
const GRAPH_PERIODS = [
    ['1 Day', '1d', 1],
    ['1 Week', '1w', 7],
    ['2 Weeks', '2w', 14],
    ['1 Month', '1m', 30],
    ['1 Quarter', '1q', 90],
    ['2 Quarters', '2q', 180],
    ['3 Quarters', '3q', 270],
    ['1 Year', '1y', 365]
].map(([label, value, days]) => ({ label, value, days }));
const PERIOD_BY_VALUE = new Map(GRAPH_PERIODS.map(period => [period.value, period]));
const GRAPH_WIDTH = 1000;
const GRAPH_HEIGHT = 560;
const GRAPH_PADDING = { top: 36, right: 36, bottom: 88, left: 94 };
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

function getRequiredChannelId() {
    const channelId = process.env.ENGAGEMENT_CHANNEL_ID?.trim();
    if (!channelId) throw new Error('Missing ENGAGEMENT_CHANNEL_ID environment variable');
    return channelId;
}

function formatNumber(value) {
    return Number(value || 0).toLocaleString('en-US');
}

function isValidPeakMinute(minute) {
    return Number.isInteger(minute) && minute >= 0 && minute < 24 * 60;
}

function formatPeakTime(minute) {
    if (!isValidPeakMinute(minute)) return 'N/A';
    const hours = String(Math.floor(minute / 60)).padStart(2, '0');
    const minutes = String(minute % 60).padStart(2, '0');
    return `${hours}:${minutes} UTC`;
}

function createOverviewEmbed(overview) {
    const startedAt = overview.started_at
        ? `<t:${Math.floor(Date.parse(overview.started_at) / 1000)}:R>`
        : '*Not yet started*';
    const shares = overview.species.length
        ? overview.species.map(row =>
            `${row.species}: **${Number(row.average_share || 0).toFixed(1)}%**`).join('\n')
        : '*No species samples yet*';
    const peaks = overview.species.length
        ? [...overview.species]
            .sort((left, right) => {
                const leftMinute = isValidPeakMinute(left.average_peak_minute)
                    ? left.average_peak_minute
                    : Infinity;
                const rightMinute = isValidPeakMinute(right.average_peak_minute)
                    ? right.average_peak_minute
                    : Infinity;
                return leftMinute - rightMinute;
            })
            .map(row => `${row.species}: ${formatPeakTime(row.average_peak_minute)}`)
            .join('\n')
        : '*No species samples yet*';

    return new EmbedBuilder()
        .setColor(0x5865F2)
        .setTitle('📈 Engagement - Population Tracking')
        .setDescription([
            '- Inspect how much a certain dinosaur species was played over a period of time.',
            '- Click the button below to grab an ephemeral message to play around with.',
            '',
            `The data collection started ${startedAt}`,
            `Total Samples in dataset: \`${formatNumber(overview.sample_count)}\``,
            "Population peak time is the average time of each species' daily population maximum, shown in UTC.",
            SAMPLE_INTERVAL_NOTE
        ].join('\n'))
        .setTimestamp(new Date())
        .addFields(
            { name: '⏱️ Species Time Shares (avg)', value: shares, inline: true },
            { name: '⬆️ Population Peaks (avg daily time, UTC)', value: peaks, inline: true }
        );
}

function createMainComponents() {
    return [new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`${COMPONENT_PREFIX}inspect`)
            .setLabel('Inspect Species Engagement Graphs')
            .setEmoji('🔍')
            .setStyle(ButtonStyle.Primary)
    )];
}

async function publishEngagementEmbedWithClient(client, database) {
    const channelId = getRequiredChannelId();
    const channel = await client.channels.fetch(channelId);
    if (!channel?.isTextBased() || !channel.messages) {
        throw new Error(`Channel ${channelId} is not a message-capable text channel`);
    }

    const payload = {
        embeds: [createOverviewEmbed(await database.getEngagementOverview())],
        components: createMainComponents()
    };
    const messageId = readStoredMessageIds().engagement_message_id;
    if (messageId) {
        let message;
        try {
            message = await channel.messages.fetch(messageId);
        } catch (error) {
            if (error.code !== 10008) throw error;
        }
        if (message) {
            await message.edit(payload);
            return messageId;
        }
    }

    const message = await channel.send(payload);
    storeMessageIds({ engagement_message_id: message.id });
    return message.id;
}

function getGridlineTimestamps(periodValue, start, end) {
    const startTime = start.getTime();
    const endTime = end.getTime();
    if (periodValue === '1d') {
        const first = Math.ceil(startTime / HOUR_MS) * HOUR_MS;
        const ticks = [];
        for (let time = first; time <= endTime; time += HOUR_MS) ticks.push(time);
        return ticks;
    }

    let first = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate());
    const step = periodValue === '1w' || periodValue === '2w' ? DAY_MS : WEEK_MS;
    if (step === WEEK_MS) {
        const daysUntilMonday = (8 - new Date(first).getUTCDay()) % 7;
        first += daysUntilMonday * DAY_MS;
    }
    if (first < startTime) first += step;

    const ticks = [];
    for (let time = first; time <= endTime; time += step) ticks.push(time);
    return ticks;
}

function formatAxisDate(timestamp, periodValue) {
    const date = new Date(timestamp);
    const month = String(date.getUTCMonth() + 1).padStart(2, '0');
    const day = String(date.getUTCDate()).padStart(2, '0');
    if (periodValue === '1d') {
        return `${month}/${day} ${String(date.getUTCHours()).padStart(2, '0')}:00`;
    }
    return `${month}/${day}`;
}

function formatGridlineLabel(timestamp, periodValue) {
    if (periodValue !== '1d') return formatAxisDate(timestamp, periodValue);
    return `${String(new Date(timestamp).getUTCHours()).padStart(2, '0')}:00`;
}

function getRollingAverageSamples(samples, start, end) {
    const startTime = start.getTime();
    const endTime = end.getTime();
    const averages = [];
    let firstInWindow = 0;
    let total = 0;

    samples.forEach((sample, index) => {
        const timestamp = Date.parse(sample.sampled_at);
        total += sample.player_count;
        while (firstInWindow <= index
            && Date.parse(samples[firstInWindow].sampled_at) <= timestamp - DAY_MS) {
            total -= samples[firstInWindow].player_count;
            firstInWindow++;
        }
        if (timestamp >= startTime && timestamp <= endTime) {
            averages.push({
                sampled_at: sample.sampled_at,
                player_count: total / (index - firstInWindow + 1)
            });
        }
    });
    return averages;
}

function createGraph(samples, start, end, periodValue, species) {
    const canvas = createCanvas(GRAPH_WIDTH, GRAPH_HEIGHT);
    const context = canvas.getContext('2d');
    const plot = {
        left: GRAPH_PADDING.left,
        top: GRAPH_PADDING.top,
        right: GRAPH_WIDTH - GRAPH_PADDING.right,
        bottom: GRAPH_HEIGHT - GRAPH_PADDING.bottom
    };
    const startTime = start.getTime();
    const endTime = end.getTime();
    const maxCount = samples.reduce(
        (maximum, sample) => Math.max(maximum, sample.player_count), 0
    );
    const populationLimit = SPECIES_POPULATION_LIMITS[species] ?? 0;
    const yMaximum = Math.max(1, Math.ceil(Math.max(maxCount, populationLimit) / 5) * 5);

    context.fillStyle = '#17191f';
    context.fillRect(0, 0, GRAPH_WIDTH, GRAPH_HEIGHT);
    context.font = '16px sans-serif';
    context.textAlign = 'right';
    context.textBaseline = 'middle';

    for (let index = 0; index <= 5; index++) {
        const value = yMaximum * index / 5;
        const y = plot.bottom - (plot.bottom - plot.top) * index / 5;
        context.strokeStyle = '#292c34';
        context.lineWidth = 1;
        context.beginPath();
        context.moveTo(plot.left, y);
        context.lineTo(plot.right, y);
        context.stroke();
        context.fillStyle = '#c5c8d0';
        context.fillText(formatNumber(value), plot.left - 12, y);
    }

    const ticks = getGridlineTimestamps(periodValue, start, end);
    ticks.forEach(timestamp => {
        const x = plot.left + (plot.right - plot.left) * (timestamp - startTime)
            / Math.max(1, endTime - startTime);
        context.strokeStyle = '#343741';
        context.lineWidth = 1;
        context.beginPath();
        context.moveTo(x, plot.top);
        context.lineTo(x, plot.bottom);
        context.stroke();
    });

    if (populationLimit > 0) {
        const y = plot.bottom - (plot.bottom - plot.top) * populationLimit / yMaximum;
        context.save();
        context.setLineDash([8, 6]);
        context.strokeStyle = '#ff4d4f';
        context.lineWidth = 2;
        context.beginPath();
        context.moveTo(plot.left, y);
        context.lineTo(plot.right, y);
        context.stroke();
        context.restore();
        context.font = 'bold 13px sans-serif';
        context.fillStyle = '#ff4d4f';
        context.textAlign = 'right';
        context.textBaseline = y < plot.top + 18 ? 'top' : 'bottom';
        context.fillText(`Limit: ${populationLimit}`, plot.right - 4, y - 4);
    }

    context.strokeStyle = '#b6bbc7';
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(plot.left, plot.top);
    context.lineTo(plot.left, plot.bottom);
    context.lineTo(plot.right, plot.bottom);
    context.stroke();

    context.fillStyle = '#c5c8d0';
    context.textAlign = 'center';
    context.textBaseline = 'top';
    context.font = '13px sans-serif';
    const labelStride = periodValue === '1d' ? 2 : Math.max(1, Math.ceil(ticks.length / 12));
    ticks.forEach((timestamp, index) => {
        if (index % labelStride !== 0) return;
        if (timestamp === startTime || timestamp === endTime) return;
        const x = plot.left + (plot.right - plot.left) * (timestamp - startTime)
            / Math.max(1, endTime - startTime);
        if (x < plot.left + 80 || x > plot.right - 80) return;
        context.fillText(formatGridlineLabel(timestamp, periodValue), x, plot.bottom + 12);
    });
    context.textAlign = 'left';
    context.fillText(formatAxisDate(startTime, periodValue), plot.left, plot.bottom + 12);
    context.textAlign = 'right';
    context.fillText(formatAxisDate(endTime, periodValue), plot.right, plot.bottom + 12);

    context.font = 'bold 16px sans-serif';
    context.fillText('Time (UTC)', (plot.left + plot.right) / 2, GRAPH_HEIGHT - 28);
    context.save();
    context.translate(24, (plot.top + plot.bottom) / 2);
    context.rotate(-Math.PI / 2);
    context.fillText('Population', 0, 0);
    context.restore();

    const span = Math.max(1, endTime - startTime);
    const drawLine = (points, color, width) => {
        if (!points.length) return;
        context.beginPath();
        points.forEach((sample, index) => {
            const x = plot.left + (plot.right - plot.left)
                * (Date.parse(sample.sampled_at) - startTime) / span;
            const y = plot.bottom - (plot.bottom - plot.top) * sample.player_count / yMaximum;
            if (index === 0) context.moveTo(x, y);
            else context.lineTo(x, y);
        });
        context.strokeStyle = color;
        context.lineWidth = width;
        context.lineJoin = 'round';
        context.stroke();
    };
    const visibleSamples = samples.filter(sample => {
        const timestamp = Date.parse(sample.sampled_at);
        return timestamp >= startTime && timestamp <= endTime;
    });
    drawLine(visibleSamples, '#7289ff', 2);
    drawLine(getRollingAverageSamples(samples, start, end), '#f1c40f', 3);

    return canvas.toBuffer('image/png');
}

function createGraphComponents(species, periodValue, speciesList) {
    if (speciesList.length > 24) {
        throw new Error('Engagement graph supports up to 24 dinosaur species plus total population');
    }
    const speciesRow = new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId(`${COMPONENT_PREFIX}species`)
            .setPlaceholder('Select a dinosaur species')
            .addOptions(
                ...speciesList.map(name => ({
                    label: name,
                    value: name,
                    default: name === species
                })),
                {
                    label: 'TOTAL POPULATION',
                    value: 'total',
                    default: species === 'total'
                }
            )
    );
    const periodRow = new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId(`${COMPONENT_PREFIX}period`)
            .setPlaceholder('Select a time period')
            .addOptions(GRAPH_PERIODS.map(period => ({
                label: period.label,
                value: period.value,
                default: period.value === periodValue
            })))
    );
    return [speciesRow, periodRow];
}

function selectedValueFromMessage(interaction, customId, fallback) {
    for (const row of interaction.message.components) {
        const component = row.components.find(item => item.customId === customId);
        const selected = component?.options?.find(option => option.default);
        if (selected) return selected.value;
    }
    return fallback;
}

async function createGraphResponse(database, species, periodValue) {
    const period = PERIOD_BY_VALUE.get(periodValue);
    if (!period) throw new Error(`Invalid engagement period: ${periodValue}`);
    const speciesList = await database.getEngagementSpecies();
    if (species !== 'total' && !speciesList.includes(species)) {
        species = speciesList[0] ?? 'total';
    }

    const latestSample = await database.getLatestEngagementSampleTimestamp();
    if (!latestSample) {
        return { content: 'No population data is available yet.', embeds: [], components: [] };
    }
    const until = new Date(latestSample);
    const since = new Date(until.getTime() - period.days * 24 * 60 * 60 * 1000);
    const historySince = new Date(since.getTime() - DAY_MS);
    const samples = await database.getEngagementGraphData(
        species,
        historySince.toISOString(),
        until.toISOString()
    );
    const image = new AttachmentBuilder(
        createGraph(samples, since, until, period.value, species),
        { name: 'engagement.png' }
    );
    const gridlineDescription = period.value === '1d'
        ? 'hourly at :00 UTC'
        : period.value === '1w' || period.value === '2w'
            ? 'daily at 00:00 UTC'
            : 'Mondays at 00:00 UTC';
    const populationLimit = SPECIES_POPULATION_LIMITS[species];
    const embed = new EmbedBuilder()
        .setColor(0x5865F2)
        .setTitle(`${species === 'total' ? 'Total Population' : species} - ${period.label}`)
        .setDescription(
            `Blue: population · Yellow: 24h rolling average`
            + `${populationLimit ? ' · Dashed red: population limit' : ''}. `
            + `Vertical lines: ${gridlineDescription}.`
        )
        .setImage('attachment://engagement.png');

    return {
        embeds: [embed],
        files: [image],
        attachments: [],
        components: createGraphComponents(species, periodValue, speciesList)
    };
}

async function handleEngagementInteraction(interaction, database) {
    if (!interaction.customId?.startsWith(COMPONENT_PREFIX)) return false;

    if (interaction.isButton() && interaction.customId === `${COMPONENT_PREFIX}inspect`) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const species = (await database.getEngagementSpecies())[0];
        await interaction.editReply(await createGraphResponse(database, species ?? 'total', '1w'));
        return true;
    }

    if (interaction.isStringSelectMenu()
        && [`${COMPONENT_PREFIX}species`, `${COMPONENT_PREFIX}period`]
            .includes(interaction.customId)) {
        await interaction.deferUpdate();
        const species = interaction.customId === `${COMPONENT_PREFIX}species`
            ? interaction.values[0]
            : selectedValueFromMessage(
                interaction,
                `${COMPONENT_PREFIX}species`,
                (await database.getEngagementSpecies())[0] ?? 'total'
            );
        const period = interaction.customId === `${COMPONENT_PREFIX}period`
            ? interaction.values[0]
            : selectedValueFromMessage(interaction, `${COMPONENT_PREFIX}period`, '1w');
        await interaction.editReply(await createGraphResponse(database, species, period));
        return true;
    }

    return false;
}

module.exports = {
    createGraph,
    createGraphComponents,
    createOverviewEmbed,
    createGraphResponse,
    getRollingAverageSamples,
    getGridlineTimestamps,
    handleEngagementInteraction,
    publishEngagementEmbedWithClient
};
