const fs = require('node:fs');
const path = require('node:path');
const sqlite3 = require('sqlite3');
const {
    Client,
    EmbedBuilder,
    GatewayIntentBits
} = require('discord.js');

const DEFAULT_GUILD_ID = '1578459431048581170';
const DEFAULT_CHANNEL_ID = '1584891597269499926';
const DEFAULT_LIMIT = 10;
const UPDATE_INTERVAL_MS = 2 * 60 * 60 * 1000;
const guildMemberCache = new Map();

const LEADERBOARDS = {
    kills: {
        title: 'Kills Leaderboard',
        emoji: '🔪',
        color: 0xff0000,
        fields: [
            { name: 'All-time', valueKey: 'kills', rankKey: 'kills_rank', ratioKey: 'kd_ratio', unit: 'kills', period: 'all-time', timestampKeys: ['updated_at'] },
            { name: 'Monthly', valueKey: 'monthly_kills', rankKey: 'monthly_kills_rank', ratioKey: 'monthly_kd_ratio', unit: 'kills', period: 'monthly', timestampKeys: ['monthly_kills_updated_at', 'monthly_updated_at', 'updated_at'] }
        ],
        updatedAtKey: 'kills_updated_at'
    },
    nesting: {
        title: 'Nesting Leaderboard',
        emoji: '🪹',
        color: 0x82c91e,
        fields: [
            { name: 'All-time', valueKey: 'nest_points', rankKey: 'nesting_rank', unit: 'points', babyKeys: ['babies', 'baby_count', 'nest_babies'], period: 'all-time', timestampKeys: ['updated_at'] },
            { name: 'Weekly', valueKey: 'weekly_nest_points', rankKey: 'weekly_nesting_rank', unit: 'points', babyKeys: ['weekly_babies', 'babies', 'baby_count', 'nest_babies'], period: 'weekly', timestampKeys: ['weekly_nesting_updated_at', 'weekly_updated_at', 'updated_at'] }
        ],
        updatedAtKey: 'nesting_updated_at'
    },
    playtime: {
        title: 'Playtime Leaderboard',
        emoji: '⏱️',
        color: 0x339af0,
        fields: [
            { name: 'All-time', valueKey: 'playtime_minutes', rankKey: 'playtime_rank', unit: '', period: 'all-time', timestampKeys: ['updated_at'] },
            { name: 'Weekly', valueKey: 'weekly_playtime_minutes', rankKey: 'weekly_playtime_rank', unit: '', period: 'weekly', timestampKeys: ['weekly_playtime_updated_at', 'weekly_updated_at', 'updated_at'] }
        ],
        updatedAtKey: 'playtime_updated_at'
    },
    wealth: {
        title: 'Wealth Leaderboard',
        emoji: '💰',
        color: 0xf59f00,
        fields: [
            { name: 'Bones', valueKey: 'bones', rankKey: 'bones_rank', unit: 'bones' },
            { name: 'Meat', valueKey: 'meat', rankKey: 'meat_rank', unit: 'meat' }
        ],
        updatedAtKeys: ['bones_updated_at', 'meat_updated_at']
    }
};

function getMessageIdFilePath() {
    if (process.env.LEADERBOARD_MESSAGE_ID_FILE) return process.env.LEADERBOARD_MESSAGE_ID_FILE;
    return fs.existsSync('/app/data')
        ? '/app/data/leaderboard_message_ids.json'
        : path.join(process.cwd(), 'data', 'leaderboard_message_ids.json');
}

function readStoredMessageIds() {
    const stored = {};
    try {
        Object.assign(stored, JSON.parse(fs.readFileSync(getMessageIdFilePath(), 'utf8')));
    } catch {}

    for (const name of Object.keys(LEADERBOARDS)) {
        const envName = `${name.toUpperCase()}_LEADERBOARD_MESSAGE_ID`;
        if (process.env[envName]) stored[`${name}_leaderboard_message_id`] = process.env[envName];
    }
    if (process.env.KILLS_LEADERBOARD_MESSAGE_ID) {
        stored.kills_leaderboard_message_id = process.env.KILLS_LEADERBOARD_MESSAGE_ID;
    }
    return stored;
}

function readStoredMessageId(name = 'kills') {
    return readStoredMessageIds()[`${name}_leaderboard_message_id`] || null;
}

function storeMessageIds(ids) {
    const filePath = getMessageIdFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const stored = readStoredMessageIds();
    fs.writeFileSync(filePath, `${JSON.stringify({ ...stored, ...ids }, null, 2)}\n`);
}

function getDatabasePath() {
    if (process.env.DATABASE_PATH) return process.env.DATABASE_PATH;
    if (fs.existsSync('/app/data/database.db')) return '/app/data/database.db';
    return path.join(process.cwd(), 'data', 'database.db');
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

function get(database, sql) {
    return new Promise((resolve, reject) => {
        database.get(sql, (error, row) => error ? reject(error) : resolve(row));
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
        const metadata = await get(database, `
            SELECT leaderboard_updated_at, kills_updated_at, nesting_updated_at,
                   playtime_updated_at, monthly_kills_updated_at,
                   weekly_nesting_updated_at, weekly_playtime_updated_at,
                   meat_updated_at, bones_updated_at
            FROM metadata WHERE id = 1
        `);

        const rows = await all(database, `
            SELECT l.*,
                   COALESCE(NULLIF(p.discord_id, ''), NULLIF(l.discord_id, '')) AS resolved_discord_id,
                   p.discord_name, p.steam_name
            FROM leaderboard l
            JOIN players p ON p.steam_id = l.steam_id
            WHERE COALESCE(NULLIF(p.discord_id, ''), NULLIF(l.discord_id, '')) IS NOT NULL
            ORDER BY l.kills DESC
        `);

        return { metadata: metadata || {}, rows, databasePath };
    } finally {
        await close(database);
    }
}

function formatNumber(value) {
    return Number(value || 0).toLocaleString('en-US');
}

function formatPlaytime(minutes) {
    const total = Number(minutes || 0);
    const hours = Math.floor(total / 60);
    const remainder = total % 60;
    if (hours > 0) return `${formatNumber(hours)}h ${remainder}m`;
    return `${remainder}m`;
}

function formatDatabaseAge(updatedAt, databasePath) {
    let referenceTime = Date.parse(updatedAt);
    if (Number.isNaN(referenceTime)) {
        try { referenceTime = fs.statSync(databasePath).mtimeMs; } catch { referenceTime = Date.now(); }
    }
    const elapsed = Math.max(0, Math.floor((Date.now() - referenceTime) / 60000));
    const days = Math.floor(elapsed / 1440);
    const hours = Math.floor((elapsed % 1440) / 60);
    const minutes = elapsed % 60;
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${minutes}m`;
    return `${minutes}m`;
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
        if (field.valueKey.includes('playtime')) value = formatPlaytime(row[field.valueKey]);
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

function isRowInCurrentPeriod(row, timestampKeys = [], period = 'all-time', now = Date.now()) {
    if (period !== 'weekly' && period !== 'monthly') return true;
    const timestampKey = timestampKeys.find(key => row[key] != null);
    if (!timestampKey) return false;
    const timestamp = parseDatabaseTimestamp(row[timestampKey]);
    return Number.isFinite(timestamp) && timestamp >= getPeriodStartMs(period, now);
}

function rankRows(memberMap, valueKey, rankKey, timestampKeys = [], period = 'all-time', now = Date.now()) {
    const limit = Math.max(1, Number(process.env.LEADERBOARD_LIMIT || DEFAULT_LIMIT));
    return [...memberMap.values()]
        .filter(row => isRowInCurrentPeriod(row, timestampKeys, period, now))
        .sort((left, right) => {
            const valueDifference = Number(right[valueKey] || 0) - Number(left[valueKey] || 0);
            if (valueDifference !== 0) return valueDifference;
            return Number(left[rankKey] || Number.MAX_SAFE_INTEGER)
                - Number(right[rankKey] || Number.MAX_SAFE_INTEGER);
        })
        .slice(0, limit);
}

function getCandidateRows(rows, fields) {
    const limit = Math.max(1, Number(process.env.LEADERBOARD_LIMIT || DEFAULT_LIMIT));
    const seen = new Set();
    const candidates = [];

    for (const field of fields) {
        const ranked = [...rows].sort((left, right) => {
            const valueDifference = Number(right[field.valueKey] || 0) - Number(left[field.valueKey] || 0);
            if (valueDifference !== 0) return valueDifference;
            return Number(left[field.rankKey] || Number.MAX_SAFE_INTEGER)
                - Number(right[field.rankKey] || Number.MAX_SAFE_INTEGER);
        }).slice(0, limit);

        for (const row of ranked) {
            const discordId = String(row.resolved_discord_id || '').trim();
            if (discordId && !seen.has(discordId)) {
                seen.add(discordId);
                candidates.push(row);
            }
        }
    }

    return candidates;
}

async function createLeaderboardEmbed(guild, leaderboard, name, memberCache = guildMemberCache) {
    const config = LEADERBOARDS[name];
    const memberMap = await resolveMembers(guild, leaderboard.rows, memberCache);
    const fields = config.fields.map(field => ({
        name: field.name,
        value: formatRows(rankRows(
            memberMap,
            field.valueKey,
            field.rankKey,
            field.timestampKeys,
            field.period
        ), field),
        inline: false
    }));

    let updatedAt = leaderboard.metadata[config.updatedAtKey]
        || leaderboard.metadata.leaderboard_updated_at;
    if (config.updatedAtKeys) {
        updatedAt = config.updatedAtKeys
            .map(key => leaderboard.metadata[key])
            .find(value => value) || leaderboard.metadata.leaderboard_updated_at;
    }

    return new EmbedBuilder()
        .setTitle(`${config.emoji} ${config.title}`)
        .setColor(config.color)
        .setTimestamp(new Date())
        .setFooter({ text: `DB age: ${formatDatabaseAge(updatedAt, leaderboard.databasePath)}` })
        .addFields(fields);
}

async function publishAllWithClient(client) {
    const guildId = process.env.GUILD_ID || DEFAULT_GUILD_ID;
    const channelId = process.env.CHANNEL_ID || DEFAULT_CHANNEL_ID;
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

        const guildId = process.env.GUILD_ID || DEFAULT_GUILD_ID;
        const channelId = process.env.CHANNEL_ID || DEFAULT_CHANNEL_ID;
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
    formatDatabaseAge,
    formatNumber,
    formatPlaytime,
    formatRows,
    getDatabasePath,
    getPeriodStartMs,
    isRowInCurrentPeriod,
    parseDatabaseTimestamp,
    rankRows,
    readLeaderboards,
    readStoredMessageId,
    readStoredMessageIds,
    resolveMembers,
    publishAllWithClient,
    storeMessageIds
};
