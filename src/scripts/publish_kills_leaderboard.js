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

function getMessageIdFilePath() {
    if (process.env.LEADERBOARD_MESSAGE_ID_FILE) {
        return process.env.LEADERBOARD_MESSAGE_ID_FILE;
    }
    return fs.existsSync('/app/data')
        ? '/app/data/leaderboard_message_ids.json'
        : path.join(process.cwd(), 'data', 'leaderboard_message_ids.json');
}

function readStoredMessageId() {
    if (process.env.KILLS_LEADERBOARD_MESSAGE_ID) {
        return process.env.KILLS_LEADERBOARD_MESSAGE_ID;
    }

    try {
        const stored = JSON.parse(fs.readFileSync(getMessageIdFilePath(), 'utf8'));
        return stored.kills_leaderboard_message_id || null;
    } catch {
        return null;
    }
}

function storeMessageId(messageId) {
    const filePath = getMessageIdFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify({
        kills_leaderboard_message_id: messageId
    }, null, 2)}\n`);
}

function getDatabasePath() {
    if (process.env.DATABASE_PATH) return process.env.DATABASE_PATH;
    if (fs.existsSync('/app/data/database.db')) return '/app/data/database.db';
    return 'C:\\Users\\lukar\\Desktop\\Nerf-Gang-Discord-Bot\\data\\database.db';
}

function openDatabaseReadOnly(databasePath) {
    return new Promise((resolve, reject) => {
        const database = new sqlite3.Database(
            databasePath,
            sqlite3.OPEN_READONLY,
            error => error ? reject(error) : resolve(database)
        );
    });
}

function all(database, sql, parameters = []) {
    return new Promise((resolve, reject) => {
        database.all(sql, parameters, (error, rows) => {
            if (error) reject(error);
            else resolve(rows);
        });
    });
}

function get(database, sql, parameters = []) {
    return new Promise((resolve, reject) => {
        database.get(sql, parameters, (error, row) => {
            if (error) reject(error);
            else resolve(row);
        });
    });
}

function close(database) {
    return new Promise(resolve => database.close(error => {
        if (error) console.error('[Leaderboard] Failed to close the read-only database:', error);
        resolve();
    }));
}

async function readLeaderboard() {
    const databasePath = getDatabasePath();
    if (!fs.existsSync(databasePath)) {
        throw new Error(`Database not found at ${databasePath}`);
    }

    const database = await openDatabaseReadOnly(databasePath);

    try {
        const metadata = await get(
            database,
            `SELECT kills_updated_at, leaderboard_updated_at
             FROM metadata
             WHERE id = 1`
        );
        const allTime = await all(
            database,
            `SELECT l.kills, l.kills_rank,
                    COALESCE(NULLIF(l.discord_id, ''), p.discord_id) AS discord_id,
                    p.discord_name, p.steam_name
             FROM leaderboard l
             JOIN players p ON p.steam_id = l.steam_id
             WHERE COALESCE(NULLIF(l.discord_id, ''), p.discord_id) IS NOT NULL
               AND l.kills >= 0
             ORDER BY l.kills DESC, l.kills_rank ASC, p.steam_name COLLATE NOCASE ASC`,
            []
        );
        const monthly = await all(
            database,
            `SELECT l.monthly_kills, l.monthly_kills_rank,
                    COALESCE(NULLIF(l.discord_id, ''), p.discord_id) AS discord_id,
                    p.discord_name, p.steam_name
             FROM leaderboard l
             JOIN players p ON p.steam_id = l.steam_id
             WHERE COALESCE(NULLIF(l.discord_id, ''), p.discord_id) IS NOT NULL
               AND l.monthly_kills >= 0
             ORDER BY l.monthly_kills DESC, l.monthly_kills_rank ASC, p.steam_name COLLATE NOCASE ASC`,
            []
        );

        return {
            allTime,
            monthly,
            updatedAt: metadata?.kills_updated_at || metadata?.leaderboard_updated_at,
            databasePath
        };
    } finally {
        await close(database);
    }
}

function formatNumber(value) {
    return Number(value || 0).toLocaleString('en-US');
}

function formatDatabaseAge(updatedAt, databasePath) {
    let referenceTime = Number.NaN;

    if (updatedAt) {
        const parsed = Date.parse(updatedAt);
        if (!Number.isNaN(parsed)) referenceTime = parsed;
    }

    if (Number.isNaN(referenceTime)) {
        try {
            referenceTime = fs.statSync(databasePath).mtimeMs;
        } catch {
            referenceTime = Date.now();
        }
    }

    const elapsedMinutes = Math.max(0, Math.floor((Date.now() - referenceTime) / 60000));
    const days = Math.floor(elapsedMinutes / 1440);
    const hours = Math.floor((elapsedMinutes % 1440) / 60);
    const minutes = elapsedMinutes % 60;

    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${minutes}m`;
    return `${minutes}m`;
}

async function resolveNames(guild, rows, memberCache = new Map()) {
    const resolved = [];
    const limit = Math.max(1, Number(process.env.LEADERBOARD_LIMIT || DEFAULT_LIMIT));

    for (let index = 0; index < rows.length && resolved.length < limit; index++) {
        const row = rows[index];
        if (!row.discord_id) continue;

        const member = memberCache.get(String(row.discord_id).trim());
        if (!member) continue;

        const name = member.displayName
            || member.user?.globalName
            || member.user?.username
            || row.discord_name
            || row.steam_name;
        resolved.push({ ...row, name, position: resolved.length + 1 });
    }

    return resolved;
}

function escapeMarkdown(value) {
    return String(value).replace(/([*_~`|])/g, '\\$1');
}

function formatRows(rows, valueKey, rankKey) {
    if (!rows.length) return 'No linked server members found';

    const lines = rows.map(row => {
        const rank = row[rankKey] == null ? '' : ` (#${formatNumber(row[rankKey])})`;
        return `**#${row.position}**${rank} — **${escapeMarkdown(row.name)}** · ${formatNumber(row[valueKey])} kills`;
    });

    return lines.join('\n');
}

async function createKillsEmbed(guild, leaderboard) {
    const memberCache = new Map();
    try {
        const members = await guild.members.fetch();
        for (const member of members.values()) {
            memberCache.set(String(member.id).trim(), member);
        }
        console.log(`[Leaderboard] Guild ${guild.id}: ${members.size} cached members; ${leaderboard.allTime.length} all-time linked rows; ${leaderboard.monthly.length} monthly linked rows`);
    } catch (error) {
        console.error('[Leaderboard] Failed to fetch guild members:', error);
    }
    const allTime = await resolveNames(guild, leaderboard.allTime, memberCache);
    const monthly = await resolveNames(guild, leaderboard.monthly, memberCache);

    return new EmbedBuilder()
        .setTitle('🔪  Kills Leaderboard')
        .setColor(6648575)
        .setTimestamp(new Date())
        .setFooter({ text: `DB age: ${formatDatabaseAge(leaderboard.updatedAt, leaderboard.databasePath)}` })
        .addFields(
            {
                name: 'All-time',
                value: formatRows(allTime, 'kills', 'kills_rank'),
                inline: true
            },
            {
                name: 'Monthly',
                value: formatRows(monthly, 'monthly_kills', 'monthly_kills_rank'),
                inline: true
            }
        );
}

async function publishWithClient(client, mode, messageId = null) {
    const guildId = process.env.GUILD_ID || DEFAULT_GUILD_ID;
    const channelId = process.env.CHANNEL_ID || DEFAULT_CHANNEL_ID;
    const leaderboard = await readLeaderboard();
    const guild = await client.guilds.fetch(guildId);
    const channel = await guild.channels.fetch(channelId);
    if (!channel?.isTextBased()) throw new Error(`Channel ${channelId} is not text-based`);

    const embed = await createKillsEmbed(guild, leaderboard);
    const targetMessageId = messageId || readStoredMessageId();

    if (mode === 'edit') {
        if (!targetMessageId) throw new Error('Message ID is required for edit mode');
        const message = await channel.messages.fetch(targetMessageId);
        await message.edit({ embeds: [embed] });
        storeMessageId(targetMessageId);
        console.log(`[Leaderboard] Edited message ${targetMessageId} in channel ${channelId}`);
        return targetMessageId;
    }

    if (mode !== 'send') throw new Error(`Unknown mode: ${mode}`);

    const message = await channel.send({ embeds: [embed] });
    storeMessageId(message.id);
    console.log(`[Leaderboard] Sent message ${message.id} to channel ${channelId}`);
    return message.id;
}

async function publish(mode, messageId) {
    if (!process.env.DISCORD_TOKEN) throw new Error('Missing DISCORD_TOKEN environment variable');

    const client = new Client({
        intents: [
            GatewayIntentBits.Guilds,
            GatewayIntentBits.GuildMembers
        ]
    });

    try {
        await client.login(process.env.DISCORD_TOKEN);
        return await publishWithClient(client, mode, messageId);
    } finally {
        client.destroy();
    }
}

async function main() {
    const mode = process.argv[2] || 'send';
    const messageId = process.argv[3];

    try {
        await publish(mode, messageId);
    } catch (error) {
        console.error(`[Leaderboard] ${error.stack || error.message}`);
        process.exitCode = 1;
    }
}

if (require.main === module) {
    main();
}

module.exports = {
    createKillsEmbed,
    formatDatabaseAge,
    formatRows,
    getDatabasePath,
    readLeaderboard,
    resolveNames,
    publishWithClient,
    readStoredMessageId,
    storeMessageId
};
