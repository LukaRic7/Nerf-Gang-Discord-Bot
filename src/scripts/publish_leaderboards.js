const fs = require('node:fs');
const path = require('node:path');
const sqlite3 = require('sqlite3');
const {
    Client,
    EmbedBuilder,
    GatewayIntentBits
} = require('discord.js');
const {
    readStoredMessageIds,
    storeMessageIds
} = require('../utils/message_ids');

const DEFAULT_LIMIT = 10;
const UPDATE_INTERVAL_MS = 2 * 60 * 60 * 1000;
const guildMemberCache = new Map();

const LEADERBOARDS = {
    kills: {
        title: 'Kills Leaderboard',
        emoji: '🔪',
        color: 0xff0000,
        fields: [
            { name: 'All-time', sourceKey: 'kills_alltime', valueKey: 'kills', rankKey: 'rank', ratioKey: 'kd_ratio', unit: 'kills', period: 'all-time' },
            { name: 'Monthly', sourceKey: 'kills_monthly', valueKey: 'kills', rankKey: 'rank', ratioKey: 'kd_ratio', unit: 'kills', period: 'monthly' }
        ]
    },
    nesting: {
        title: 'Nesting Leaderboard',
        emoji: '🪹',
        color: 0x82c91e,
        fields: [
            { name: 'All-time', sourceKey: 'nesting_alltime', valueKey: 'points', rankKey: 'rank', unit: 'points', babyKeys: ['babies'], period: 'all-time' },
            { name: 'Weekly', sourceKey: 'nesting_weekly', valueKey: 'points', rankKey: 'rank', unit: 'points', babyKeys: ['babies'], period: 'weekly' }
        ]
    },
    playtime: {
        title: 'Playtime Leaderboard',
        emoji: '⏱️',
        color: 0x339af0,
        fields: [
            { name: 'All-time', sourceKey: 'playtime_alltime', valueKey: 'minutes', rankKey: 'rank', unit: '', format: 'playtime', period: 'all-time' },
            { name: 'Weekly', sourceKey: 'playtime_weekly', valueKey: 'minutes', rankKey: 'rank', unit: '', format: 'playtime', period: 'weekly' }
        ]
    },
    wealth: {
        title: 'Wealth Leaderboard',
        emoji: '💰',
        color: 0xf59f00,
        fields: [
            { name: 'Bones', sourceKey: 'bones', valueKey: 'bones', rankKey: 'rank', unit: 'bones' },
            { name: 'Meat', sourceKey: 'meat', valueKey: 'meat', rankKey: 'rank', unit: 'meat' }
        ]
    }
};

const SOURCE_TABLES = {
    kills_alltime: { table: 'kills_alltime', kdTable: 'kd_alltime' },
    kills_monthly: { table: 'kills_monthly', kdTable: 'kd_monthly' },
    nesting_alltime: { table: 'nesting_alltime' },
    nesting_weekly: { table: 'nesting_weekly' },
    playtime_alltime: { table: 'playtime_alltime' },
    playtime_weekly: { table: 'playtime_weekly' },
    bones: { table: 'bones_leaderboard' },
    meat: { table: 'meat_leaderboard' }
};

function readStoredMessageId(name = 'kills') {
    return readStoredMessageIds()[`${name}_leaderboard_message_id`] || null;
}

function getDatabasePath() {
    if (process.env.DATABASE_PATH) return process.env.DATABASE_PATH;
    if (fs.existsSync('/app/data/database.db')) return '/app/data/database.db';
    return path.join(process.cwd(), 'data', 'database.db');
}

function getRequiredEnvironmentVariable(name) {
    const value = process.env[name]?.trim();
    if (!value) throw new Error(`Missing ${name} environment variable`);
    return value;
}

function openDatabaseReadOnly(databasePath) {
    return new Promise((resolve, reject) => {
        const database = new sqlite3.Database(databasePath, sqlite3.OPEN_READONLY,
            error => error ? reject(error) : resolve(database));
    });
}

function all(database, sql) {
    return new Promise((resolve, reject) => {
        database.all(sql, (error, rows) => error ? reject(error) : resolve(rows));
    });
}

function close(database) {
    return new Promise(resolve => database.close(error => {
        if (error) console.error('[Leaderboard] Failed to close database:', error);
        resolve();
    }));
}

async function readLeaderboards() {
    const databasePath = getDatabasePath();
    if (!fs.existsSync(databasePath)) throw new Error(`Database not found at ${databasePath}`);

    const database = await openDatabaseReadOnly(databasePath);
    try {
        const statusRows = await all(database, `
            SELECT leaderboard_key, refreshed_at
            FROM leaderboard_status
        `);
        const statuses = Object.fromEntries(
            statusRows.map(row => [row.leaderboard_key, row.refreshed_at])
        );
        const rows = {};

        for (const [sourceKey, source] of Object.entries(SOURCE_TABLES)) {
            const kdJoin = source.kdTable
                ? `LEFT JOIN "${source.kdTable}" kd ON kd.player_id = l.player_id`
                : '';
            const kdColumn = source.kdTable
                ? `, COALESCE(kd.kd,
                    CASE WHEN l.deaths = 0 THEN CAST(l.kills AS REAL)
                    ELSE CAST(l.kills AS REAL) / l.deaths END) AS kd_ratio`
                : '';
            rows[sourceKey] = await all(database, `
                SELECT l.*,
                       p.discord_id AS resolved_discord_id,
                       p.discord_name, p.steam_name${kdColumn}
                FROM "${source.table}" l
                JOIN players p ON p.id = l.player_id
                ${kdJoin}
                WHERE NULLIF(TRIM(p.discord_id), '') IS NOT NULL
                ORDER BY l.rank ASC
            `);
        }

        return { statuses, rows, databasePath };
    } finally {
        await close(database);
    }
}

function formatNumber(value) {
    return Number(value || 0).toLocaleString('en-US');
}

function formatPlaytime(minutes) {
    const total = Math.round(Number(minutes || 0));
    const hours = Math.floor(total / 60);
    const remainder = total % 60;
    if (hours > 0) return `${formatNumber(hours)}h ${remainder}m`;
    return `${remainder}m`;
}

function escapeMarkdown(value) {
    return String(value).replace(/([*_~`|])/g, '\\$1');
}

async function resolveMembers(guild, rows, memberCache = guildMemberCache) {
    const linked = new Map();
    if (memberCache.size === 0) {
        try {
            const members = await guild.members.fetch();
            for (const member of members.values()) {
                memberCache.set(String(member.id).trim(), member);
            }
        } catch (error) {
            console.error('[Leaderboard] Failed to fetch guild members:', error);
        }
    }

    const databaseDiscordIds = new Set(
        rows.map(row => String(row.resolved_discord_id || '').trim()).filter(Boolean)
    );
    let overlapCount = 0;
    for (const row of rows) {
        const discordId = String(row.resolved_discord_id || '').trim();
        const member = memberCache.get(discordId);
        if (!member) continue;
        overlapCount++;
        const name = member.displayName || member.user?.globalName || member.user?.username
            || row.discord_name || row.steam_name;
        linked.set(discordId, { ...row, name });
    }

    console.log(`[Leaderboard] Guild ${guild.id}: ${memberCache.size} guild members; ${databaseDiscordIds.size} database Discord IDs; ${overlapCount} matched rows; ${linked.size} linked players`);
    return linked;
}

function formatRows(rows, field) {
    if (!rows.length) return 'No linked server members found';
    return rows.map((row, index) => {
        const rank = row[field.rankKey] == null
            ? ''
            : ` (#${formatNumber(row[field.rankKey])})`;
        let value = formatNumber(row[field.valueKey]);
        if (field.format === 'playtime') value = formatPlaytime(row[field.valueKey]);
        let detail = '';
        if (field.babyKeys) {
            const babyKey = field.babyKeys.find(key => row[key] != null);
            const babies = Number(row[babyKey] || 0);
            detail = babyKey ? ` (${formatNumber(babies)} babies)` : '';
        }
        if (field.ratioKey) {
            const ratio = Number(row[field.ratioKey] || 0);
            detail = ` (${ratio.toFixed(2)} kdr)`;
        }
        return `**#${index + 1}**${rank} - **${escapeMarkdown(row.name)}** • ${value} ${field.unit}${detail}`;
    }).join('\n');
}

function parseDatabaseTimestamp(value) {
    if (typeof value !== 'string' && typeof value !== 'number') return NaN;
    if (typeof value === 'number') return value;
    const trimmed = value.trim();
    if (!trimmed) return NaN;
    let timestamp = Date.parse(trimmed);
    if (Number.isNaN(timestamp) && /^\d{4}-\d{2}-\d{2}[ T]/.test(trimmed)) {
        timestamp = Date.parse(`${trimmed.replace(' ', 'T')}Z`);
    }
    return timestamp;
}

function getPeriodStartMs(period, now = Date.now()) {
    const date = new Date(now);
    if (period === 'weekly') {
        const utc = new Date(Date.UTC(
            date.getUTCFullYear(),
            date.getUTCMonth(),
            date.getUTCDate()
        ));
        const daysSinceMonday = (utc.getUTCDay() + 6) % 7;
        utc.setUTCDate(utc.getUTCDate() - daysSinceMonday);
        return utc.getTime();
    }
    if (period === 'monthly') {
        return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
    }
    return null;
}

function rankRows(memberMap, field, updatedAt, now = Date.now()) {
    const configuredLimit = Number(process.env.LEADERBOARD_LIMIT || DEFAULT_LIMIT);
    const limit = Number.isInteger(configuredLimit) && configuredLimit > 0
        ? configuredLimit
        : DEFAULT_LIMIT;
    if (field.period === 'weekly' || field.period === 'monthly') {
        const refreshedAt = parseDatabaseTimestamp(updatedAt);
        if (!Number.isFinite(refreshedAt) || refreshedAt < getPeriodStartMs(field.period, now)) {
            return [];
        }
    }
    return [...memberMap.values()]
        .sort((left, right) => {
            const valueDifference = Number(right[field.valueKey] || 0) - Number(left[field.valueKey] || 0);
            if (valueDifference !== 0) return valueDifference;
            return Number(left[field.rankKey] || Number.MAX_SAFE_INTEGER)
                - Number(right[field.rankKey] || Number.MAX_SAFE_INTEGER);
        })
        .slice(0, limit);
}

async function createLeaderboardEmbed(guild, leaderboard, name, memberCache = guildMemberCache) {
    const config = LEADERBOARDS[name];
    const fields = [];
    const timestamps = [];

    for (const field of config.fields) {
        const memberMap = await resolveMembers(
            guild,
            leaderboard.rows[field.sourceKey] || [],
            memberCache
        );
        const updatedAt = leaderboard.statuses[field.sourceKey];
        const parsedUpdatedAt = parseDatabaseTimestamp(updatedAt);
        if (Number.isFinite(parsedUpdatedAt)) timestamps.push(parsedUpdatedAt);
        fields.push({
            name: field.name,
            value: formatRows(rankRows(memberMap, field, updatedAt), field),
            inline: false
        });
    }

    const footerText = config.fields.map(field => {
        const updatedAt = leaderboard.statuses[field.sourceKey];
        const parsed = parseDatabaseTimestamp(updatedAt);
        const formatted = Number.isFinite(parsed) ? new Date(parsed).toISOString() : 'unavailable';
        return `${field.name} updated: ${formatted}`;
    }).join(' • ');
    const embed = new EmbedBuilder()
        .setTitle(`${config.emoji} ${config.title}`)
        .setColor(config.color)
        .setFooter({ text: footerText })
        .addFields(fields);
    if (timestamps.length > 0) embed.setTimestamp(new Date(Math.max(...timestamps)));
    return embed;
}

async function publishAllWithClient(client) {
    const guildId = getRequiredEnvironmentVariable('GUILD_ID');
    const channelId = getRequiredEnvironmentVariable('LEADERBOARD_CHANNEL_ID');
    const leaderboard = await readLeaderboards();
    const guild = await client.guilds.fetch(guildId);
    const channel = await guild.channels.fetch(channelId);
    if (!channel?.isTextBased()) throw new Error(`Channel ${channelId} is not text-based`);
    guildMemberCache.clear();

    const storedIds = readStoredMessageIds();
    const newIds = {};

    for (const name of Object.keys(LEADERBOARDS)) {
        const embed = await createLeaderboardEmbed(guild, leaderboard, name);
        const messageId = storedIds[`${name}_leaderboard_message_id`];

        if (messageId) {
            try {
                const message = await channel.messages.fetch(messageId);
                await message.edit({ embeds: [embed] });
                newIds[`${name}_leaderboard_message_id`] = messageId;
                console.log(`[Leaderboard] Edited ${name} message ${messageId}`);
                continue;
            } catch (error) {
                if (error.code !== 10008) console.error(`[Leaderboard] Failed to edit ${name}:`, error);
            }
        }

        const message = await channel.send({ embeds: [embed] });
        newIds[`${name}_leaderboard_message_id`] = message.id;
        console.log(`[Leaderboard] Sent ${name} message ${message.id}`);
    }

    storeMessageIds(newIds);
    return newIds;
}

async function publish(mode, name, messageId) {
    if (!process.env.DISCORD_TOKEN) throw new Error('Missing DISCORD_TOKEN environment variable');
    const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers] });
    try {
        await client.login(process.env.DISCORD_TOKEN);
        if (mode === 'all') return await publishAllWithClient(client);
        if (!LEADERBOARDS[name]) throw new Error(`Unknown leaderboard: ${name}`);

        const guildId = getRequiredEnvironmentVariable('GUILD_ID');
        const channelId = getRequiredEnvironmentVariable('LEADERBOARD_CHANNEL_ID');
        const guild = await client.guilds.fetch(guildId);
        const channel = await guild.channels.fetch(channelId);
        const leaderboard = await readLeaderboards();
        const embed = await createLeaderboardEmbed(guild, leaderboard, name);
        const targetId = messageId || readStoredMessageId(name);
        if (mode === 'edit') {
            if (!targetId) throw new Error(`Message ID required for ${name}`);
            const message = await channel.messages.fetch(targetId);
            await message.edit({ embeds: [embed] });
            storeMessageIds({ [`${name}_leaderboard_message_id`]: targetId });
            return targetId;
        }
        const message = await channel.send({ embeds: [embed] });
        storeMessageIds({ [`${name}_leaderboard_message_id`]: message.id });
        return message.id;
    } finally {
        client.destroy();
    }
}

async function main() {
    const mode = process.argv[2] || 'all';
    const name = process.argv[3];
    const messageId = process.argv[4];
    try {
        await publish(mode, name, messageId);
    } catch (error) {
        console.error(`[Leaderboard] ${error.stack || error.message}`);
        process.exitCode = 1;
    }
}

if (require.main === module) main();

module.exports = {
    LEADERBOARDS,
    UPDATE_INTERVAL_MS,
    createLeaderboardEmbed,
    formatNumber,
    formatPlaytime,
    formatRows,
    getDatabasePath,
    getPeriodStartMs,
    parseDatabaseTimestamp,
    rankRows,
    readLeaderboards,
    readStoredMessageId,
    readStoredMessageIds,
    resolveMembers,
    publishAllWithClient,
    storeMessageIds
};
