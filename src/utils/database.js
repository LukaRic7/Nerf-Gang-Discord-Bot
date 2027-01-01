const sqlite3 = require('sqlite3').verbose();
const { open } = require('sqlite');
const fs = require('node:fs/promises');
const path = require('node:path');

const LEADERBOARD_TABLES = {
    kills_alltime: { table: 'kills_alltime', fields: ['rank', 'kills', 'deaths', 'favorite_dino'] },
    kills_monthly: { table: 'kills_monthly', fields: ['rank', 'kills', 'deaths', 'favorite_dino'] },
    kd_alltime: { table: 'kd_alltime', fields: ['rank', 'kd'] },
    kd_monthly: { table: 'kd_monthly', fields: ['rank', 'kd'] },
    nesting_alltime: {
        table: 'nesting_alltime',
        fields: ['rank', 'babies', 'points', 'most_nested_dino', 'most_nested_count']
    },
    nesting_weekly: {
        table: 'nesting_weekly',
        fields: ['rank', 'babies', 'points', 'most_nested_dino', 'most_nested_count']
    },
    playtime_alltime: { table: 'playtime_alltime', fields: ['rank', 'minutes'] },
    playtime_weekly: { table: 'playtime_weekly', fields: ['rank', 'minutes'] },
    survival_alltime: {
        table: 'survival_alltime',
        fields: ['rank', 'survival_minutes', 'dino_type']
    },
    survival_weekly: {
        table: 'survival_weekly',
        fields: ['rank', 'survival_minutes', 'dino_type']
    },
    meat: { table: 'meat_leaderboard', fields: ['rank', 'meat'] },
    bones: { table: 'bones_leaderboard', fields: ['rank', 'bones'] }
};

const SCHEMA = `
    CREATE TABLE IF NOT EXISTS players (
        id INTEGER PRIMARY KEY,
        steam_id TEXT UNIQUE,
        steam_name TEXT,
        discord_id TEXT UNIQUE,
        discord_name TEXT,
        discord_avatar_url TEXT,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CHECK (
            steam_id IS NOT NULL
            OR discord_id IS NOT NULL
            OR NULLIF(TRIM(steam_name), '') IS NOT NULL
            OR NULLIF(TRIM(discord_name), '') IS NOT NULL
        )
    );

    CREATE TABLE IF NOT EXISTS bones_leaderboard (
        player_id INTEGER PRIMARY KEY REFERENCES players(id),
        rank INTEGER NOT NULL UNIQUE CHECK (rank >= 1),
        bones INTEGER NOT NULL CHECK (bones >= 0)
    );
    CREATE TABLE IF NOT EXISTS meat_leaderboard (
        player_id INTEGER PRIMARY KEY REFERENCES players(id),
        rank INTEGER NOT NULL UNIQUE CHECK (rank >= 1),
        meat INTEGER NOT NULL CHECK (meat >= 0)
    );
    CREATE TABLE IF NOT EXISTS kd_alltime (
        player_id INTEGER PRIMARY KEY REFERENCES players(id),
        rank INTEGER NOT NULL UNIQUE CHECK (rank >= 1),
        kd REAL NOT NULL CHECK (kd >= 0)
    );
    CREATE TABLE IF NOT EXISTS kd_monthly (
        player_id INTEGER PRIMARY KEY REFERENCES players(id),
        rank INTEGER NOT NULL UNIQUE CHECK (rank >= 1),
        kd REAL NOT NULL CHECK (kd >= 0)
    );
    CREATE TABLE IF NOT EXISTS kills_alltime (
        player_id INTEGER PRIMARY KEY REFERENCES players(id),
        rank INTEGER NOT NULL UNIQUE CHECK (rank >= 1),
        kills INTEGER NOT NULL CHECK (kills >= 0),
        deaths INTEGER NOT NULL CHECK (deaths >= 0),
        favorite_dino TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS kills_monthly (
        player_id INTEGER PRIMARY KEY REFERENCES players(id),
        rank INTEGER NOT NULL UNIQUE CHECK (rank >= 1),
        kills INTEGER NOT NULL CHECK (kills >= 0),
        deaths INTEGER NOT NULL CHECK (deaths >= 0),
        favorite_dino TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS nesting_alltime (
        player_id INTEGER PRIMARY KEY REFERENCES players(id),
        rank INTEGER NOT NULL UNIQUE CHECK (rank >= 1),
        babies INTEGER NOT NULL CHECK (babies >= 0),
        points INTEGER NOT NULL CHECK (points >= 0),
        most_nested_dino TEXT NOT NULL,
        most_nested_count INTEGER NOT NULL CHECK (most_nested_count >= 0)
    );
    CREATE TABLE IF NOT EXISTS nesting_weekly (
        player_id INTEGER PRIMARY KEY REFERENCES players(id),
        rank INTEGER NOT NULL UNIQUE CHECK (rank >= 1),
        babies INTEGER NOT NULL CHECK (babies >= 0),
        points INTEGER NOT NULL CHECK (points >= 0),
        most_nested_dino TEXT NOT NULL,
        most_nested_count INTEGER NOT NULL CHECK (most_nested_count >= 0)
    );
    CREATE TABLE IF NOT EXISTS playtime_alltime (
        player_id INTEGER PRIMARY KEY REFERENCES players(id),
        rank INTEGER NOT NULL UNIQUE CHECK (rank >= 1),
        minutes REAL NOT NULL CHECK (minutes >= 0)
    );
    CREATE TABLE IF NOT EXISTS playtime_weekly (
        player_id INTEGER PRIMARY KEY REFERENCES players(id),
        rank INTEGER NOT NULL UNIQUE CHECK (rank >= 1),
        minutes REAL NOT NULL CHECK (minutes >= 0)
    );
    CREATE TABLE IF NOT EXISTS survival_alltime (
        player_id INTEGER PRIMARY KEY REFERENCES players(id),
        rank INTEGER NOT NULL UNIQUE CHECK (rank >= 1),
        survival_minutes INTEGER NOT NULL CHECK (survival_minutes >= 0),
        dino_type TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS survival_weekly (
        player_id INTEGER PRIMARY KEY REFERENCES players(id),
        rank INTEGER NOT NULL UNIQUE CHECK (rank >= 1),
        survival_minutes INTEGER NOT NULL CHECK (survival_minutes >= 0),
        dino_type TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS leaderboard_status (
        leaderboard_key TEXT PRIMARY KEY,
        refreshed_at DATETIME NOT NULL,
        CHECK (leaderboard_key IN (
            'kills_alltime', 'kills_monthly', 'kd_alltime', 'kd_monthly',
            'nesting_alltime', 'nesting_weekly', 'playtime_alltime',
            'playtime_weekly', 'survival_alltime', 'survival_weekly', 'meat', 'bones'
        ))
    );
    CREATE TABLE IF NOT EXISTS engagement_samples (
        id INTEGER PRIMARY KEY,
        fetched_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS engagement_counts (
        id INTEGER PRIMARY KEY,
        sample_id INTEGER NOT NULL REFERENCES engagement_samples(id),
        species TEXT NOT NULL,
        count INTEGER NOT NULL CHECK (count >= 0),
        UNIQUE (sample_id, species)
    );
    CREATE TABLE IF NOT EXISTS note_authors (
        discord_id TEXT PRIMARY KEY,
        discord_displayname TEXT,
        discord_username TEXT,
        last_note_at DATETIME
    );
    CREATE TABLE IF NOT EXISTS notes (
        id INTEGER PRIMARY KEY,
        author_discord_id TEXT NOT NULL REFERENCES note_authors(discord_id),
        recipient_id INTEGER NOT NULL REFERENCES players(id),
        message TEXT NOT NULL,
        is_positive INTEGER NOT NULL CHECK (is_positive IN (0, 1)),
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_engagement_counts_species
        ON engagement_counts(species);
    CREATE INDEX IF NOT EXISTS idx_engagement_samples_fetched_at
        ON engagement_samples(fetched_at);
    CREATE INDEX IF NOT EXISTS idx_notes_author ON notes(author_discord_id);
    CREATE INDEX IF NOT EXISTS idx_notes_recipient ON notes(recipient_id);
`;

function normalizeId(value) {
    if (value === null || value === undefined) return null;
    const id = String(value).trim();
    return id && !['none', 'null', 'undefined'].includes(id.toLowerCase()) ? id : null;
}

class DatabaseManager {
    constructor(dbFilePath) {
        this.dbFilePath = dbFilePath;
        this.db = null;
        this.writeQueue = Promise.resolve();
    }

    async init() {
        await fs.mkdir(path.dirname(this.dbFilePath), { recursive: true });
        this.db = await open({ filename: this.dbFilePath, driver: sqlite3.Database });
        await this.db.exec('PRAGMA journal_mode = WAL');
        await this.db.exec('PRAGMA foreign_keys = ON');
        await this.db.exec(SCHEMA);
        console.log(`Database connected at: "${this.dbFilePath}"`);
    }

    runTransaction(callback) {
        if (!this.db) throw new Error('Database has not been initialized');
        const transaction = this.writeQueue.then(async () => {
            await this.db.exec('BEGIN IMMEDIATE');
            try {
                const result = await callback();
                await this.db.exec('COMMIT');
                return result;
            } catch (error) {
                await this.db.exec('ROLLBACK');
                throw error;
            }
        });
        this.writeQueue = transaction.catch(() => {});
        return transaction;
    }

    async resolvePlayer(entry) {
        const player = entry.player;
        const steamId = normalizeId(player.steam_id);
        const discordId = normalizeId(player.discord_id);
        const steamMatch = steamId
            ? await this.db.get('SELECT * FROM players WHERE steam_id = ?', [steamId])
            : null;
        const discordMatch = discordId
            ? await this.db.get('SELECT * FROM players WHERE discord_id = ?', [discordId])
            : null;

        const discordSteamConflict = Boolean(
            discordMatch && steamId && discordMatch.steam_id && discordMatch.steam_id !== steamId
        );
        let existing = steamMatch ?? (discordSteamConflict ? null : discordMatch);
        let discordIdAvailable = Boolean(discordId) && !discordSteamConflict;
        if (discordSteamConflict) {
            console.warn(
                `[Nerf API] Discord ID ${discordId} is already linked to Steam ID `
                + `${discordMatch.steam_id}; keeping Steam ID ${steamId} separate.`
            );
        }
        if (steamMatch && discordMatch && steamMatch.id !== discordMatch.id) {
            discordIdAvailable = false;
            console.warn(
                `[Nerf API] Conflicting Steam/Discord identities for ${steamId}; `
                + `keeping the existing player links separate.`
            );
        }

        if (!existing) {
            const nameType = entry.name_type === 'discord' ? 'discord_name' : 'steam_name';
            const name = player[nameType];
            if (name) {
                const candidates = await this.db.all(
                    `SELECT * FROM players WHERE "${nameType}" = ? COLLATE NOCASE`,
                    [name]
                );
                if (candidates.length === 1) {
                    const candidate = candidates[0];
                    const steamConflict = steamId && candidate.steam_id
                        && candidate.steam_id !== steamId;
                    const discordConflict = discordId && candidate.discord_id
                        && candidate.discord_id !== discordId;
                    if (!steamConflict && !discordConflict) existing = candidate;
                }
            }
        }

        if (!existing) {
            const result = await this.db.run(`
                INSERT INTO players (
                    steam_id, steam_name, discord_id, discord_name, discord_avatar_url
                ) VALUES (?, ?, ?, ?, ?)
            `, [
                steamId, player.steam_name ?? null,
                discordIdAvailable ? discordId : null,
                player.discord_name ?? null, player.discord_avatar_url ?? null
            ]);
            return result.lastID;
        }

        const linkedDiscordPlayer = discordId
            ? await this.db.get('SELECT id FROM players WHERE discord_id = ?', [discordId])
            : null;
        if (linkedDiscordPlayer && linkedDiscordPlayer.id !== existing.id) {
            discordIdAvailable = false;
            console.warn(
                `[Nerf API] Discord ID ${discordId} is already linked to another player; `
                + `not changing player ${existing.id}.`
            );
        }

        const updates = {};
        if (!existing.steam_id && steamId) updates.steam_id = steamId;
        if (player.steam_name) updates.steam_name = player.steam_name;
        if (player.discord_name) updates.discord_name = player.discord_name;
        if (discordIdAvailable && (!existing.discord_id || existing.discord_id === discordId)) {
            if (discordId) updates.discord_id = discordId;
            if (player.discord_avatar_url) {
                updates.discord_avatar_url = player.discord_avatar_url;
            }
        }
        const fields = Object.keys(updates);
        if (fields.length > 0) {
            await this.db.run(
                `UPDATE players SET ${fields.map(field => `"${field}" = ?`).join(', ')} WHERE id = ?`,
                [...fields.map(field => updates[field]), existing.id]
            );
        }
        return existing.id;
    }

    async replaceLeaderboard(sourceKey, entries, fetchedAt = new Date().toISOString()) {
        const source = LEADERBOARD_TABLES[sourceKey];
        if (!source) throw new Error(`Unknown leaderboard source: ${sourceKey}`);
        if (!Array.isArray(entries) || entries.length > 500) {
            throw new Error('A leaderboard snapshot must contain at most 500 entries');
        }
        if (!Number.isFinite(Date.parse(fetchedAt))) {
            throw new Error('fetchedAt must be a valid timestamp');
        }

        return this.runTransaction(async () => {
            await this.db.run(`DELETE FROM "${source.table}"`);
            const placeholders = ['?', ...source.fields.map(() => '?')].join(', ');
            const columns = ['player_id', ...source.fields]
                .map(field => `"${field}"`).join(', ');
            const insert = await this.db.prepare(
                `INSERT INTO "${source.table}" (${columns}) VALUES (${placeholders})`
            );
            const insertedPlayerIds = new Set();
            let insertedCount = 0;
            try {
                for (const entry of entries) {
                    if (!entry || !entry.player || !entry.values) {
                        throw new Error(`${sourceKey} entries require player and values`);
                    }
                    const playerId = await this.resolvePlayer(entry);
                    if (insertedPlayerIds.has(playerId)) {
                        console.warn(
                            `[Nerf API] Skipping duplicate player ${playerId} in ${sourceKey}.`
                        );
                        continue;
                    }
                    insertedPlayerIds.add(playerId);
                    await insert.run([
                        playerId,
                        ...source.fields.map(field => entry.values[field])
                    ]);
                    insertedCount++;
                }
            } finally {
                await insert.finalize();
            }
            await this.db.run(`
                INSERT INTO leaderboard_status (leaderboard_key, refreshed_at)
                VALUES (?, ?)
                ON CONFLICT(leaderboard_key) DO UPDATE
                SET refreshed_at = excluded.refreshed_at
            `, [sourceKey, fetchedAt]);
            return insertedCount;
        });
    }

    async saveEngagementSample({ total, populations }, fetchedAt = new Date().toISOString()) {
        if (!Number.isInteger(total) || total < 0 || !Array.isArray(populations)) {
            throw new Error('Population snapshot requires a non-negative total and populations array');
        }
        if (!Number.isFinite(Date.parse(fetchedAt))) {
            throw new Error('fetchedAt must be a valid timestamp');
        }
        const seen = new Set(['total']);
        const counts = [{ species: 'total', count: total }];
        for (const population of populations) {
            if (
                typeof population.species !== 'string'
                || !population.species.trim()
                || !Number.isInteger(population.count)
                || population.count < 0
                || seen.has(population.species)
            ) {
                throw new Error('Population snapshot contains an invalid or duplicate species');
            }
            seen.add(population.species);
            counts.push({ species: population.species, count: population.count });
        }

        return this.runTransaction(async () => {
            const result = await this.db.run(
                'INSERT INTO engagement_samples (fetched_at) VALUES (?)',
                [fetchedAt]
            );
            const insert = await this.db.prepare(`
                INSERT INTO engagement_counts (sample_id, species, count) VALUES (?, ?, ?)
            `);
            try {
                for (const item of counts) {
                    await insert.run([result.lastID, item.species, item.count]);
                }
            } finally {
                await insert.finalize();
            }
            return result.lastID;
        });
    }

    async getEngagementSamples(since = null, maxPoints = 2001) {
        if (maxPoints !== null && (!Number.isInteger(maxPoints) || maxPoints < 1)) {
            throw new Error('maxPoints must be a positive integer or null');
        }
        const filter = since ? 'AND s.fetched_at >= ?' : '';
        const parameters = since ? [since] : [];
        const rows = await this.db.all(`
            SELECT s.fetched_at AS sampled_at, c.count AS player_count
            FROM engagement_samples s
            JOIN engagement_counts c ON c.sample_id = s.id AND c.species = 'total'
            WHERE 1 = 1 ${filter}
            ORDER BY s.fetched_at ASC, s.id ASC
        `, parameters);
        if (maxPoints === null || rows.length <= maxPoints) return rows;

        const first = Date.parse(rows[0].sampled_at);
        const duration = Math.max(1, Date.now() - first);
        const buckets = new Map();
        for (const row of rows) {
            const bucket = Math.min(
                maxPoints - 1,
                Math.floor((Date.parse(row.sampled_at) - first) * maxPoints / duration)
            );
            const current = buckets.get(bucket) ?? {
                sampled_at: row.sampled_at, total: 0, count: 0
            };
            current.total += row.player_count;
            current.count++;
            buckets.set(bucket, current);
        }
        return [...buckets.values()].map(bucket => ({
            sampled_at: bucket.sampled_at,
            player_count: bucket.total / bucket.count
        }));
    }

    async getEngagementExtremes(since = null) {
        const filter = since ? 'AND s.fetched_at >= ?' : '';
        return this.db.get(`
            SELECT MIN(c.count) AS low, MAX(c.count) AS peak
            FROM engagement_samples s
            JOIN engagement_counts c ON c.sample_id = s.id AND c.species = 'total'
            WHERE 1 = 1 ${filter}
        `, since ? [since] : []);
    }

    async getMetadata() {
        return this.db.get(`
            SELECT
                (SELECT COUNT(*) FROM players) AS player_count,
                (SELECT MAX(refreshed_at) FROM leaderboard_status) AS leaderboard_updated_at
        `);
    }

    async getLeaderboardStatus() {
        return this.db.all(`
            SELECT leaderboard_key, refreshed_at
            FROM leaderboard_status
            ORDER BY leaderboard_key
        `);
    }

    async close() {
        await this.writeQueue;
        if (this.db) {
            await this.db.close();
            this.db = null;
        }
    }
}

module.exports = DatabaseManager;
