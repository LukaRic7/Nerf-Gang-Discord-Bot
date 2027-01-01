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

const PLAYER_LEADERBOARD_TABLES = [
    { label: 'Kills — All-time', table: 'kills_alltime', value: 'kills', unit: 'kills' },
    { label: 'Kills — Monthly', table: 'kills_monthly', value: 'kills', unit: 'kills' },
    { label: 'K/D — All-time', table: 'kd_alltime', value: 'kd', format: 'ratio' },
    { label: 'K/D — Monthly', table: 'kd_monthly', value: 'kd', format: 'ratio' },
    {
        label: 'Nesting — All-time',
        table: 'nesting_alltime',
        value: 'points',
        unit: 'points',
        detail: 'babies'
    },
    {
        label: 'Nesting — Weekly',
        table: 'nesting_weekly',
        value: 'points',
        unit: 'points',
        detail: 'babies'
    },
    { label: 'Playtime — All-time', table: 'playtime_alltime', value: 'minutes', format: 'duration' },
    { label: 'Playtime — Weekly', table: 'playtime_weekly', value: 'minutes', format: 'duration' },
    {
        label: 'Survival — All-time',
        table: 'survival_alltime',
        value: 'survival_minutes',
        format: 'duration',
        detail: 'dino_type'
    },
    {
        label: 'Survival — Weekly',
        table: 'survival_weekly',
        value: 'survival_minutes',
        format: 'duration',
        detail: 'dino_type'
    },
    { label: 'Bones', table: 'bones_leaderboard', value: 'bones', unit: 'bones' },
    { label: 'Meat', table: 'meat_leaderboard', value: 'meat', unit: 'meat' }
];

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
    CREATE INDEX IF NOT EXISTS idx_players_steam_name_nocase
        ON players(steam_name COLLATE NOCASE);
    CREATE INDEX IF NOT EXISTS idx_players_discord_name_nocase
        ON players(discord_name COLLATE NOCASE);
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

    async createPlayerFromRecords(criteria) {
        if (!this.db) throw new Error('Database has not been initialized');
        if (!criteria || typeof criteria !== 'object') {
            throw new Error('Player identity details are required');
        }
        const steamId = normalizeId(criteria.steamId);
        const discordId = normalizeId(criteria.discordId);
        const steamName = typeof criteria.steamName === 'string'
            ? criteria.steamName.trim() || null
            : null;
        const discordName = typeof criteria.discordName === 'string'
            ? criteria.discordName.trim() || null
            : null;
        if (!steamId && !discordId && !steamName && !discordName) {
            throw new Error('At least one player identity field is required');
        }

        return this.runTransaction(async () => {
            const steamMatch = steamId
                ? await this.db.get('SELECT * FROM players WHERE steam_id = ?', [steamId])
                : null;
            const discordMatch = discordId
                ? await this.db.get('SELECT * FROM players WHERE discord_id = ?', [discordId])
                : null;
            if (steamMatch && discordMatch && steamMatch.id !== discordMatch.id) {
                throw new Error('The provided Steam and Discord IDs belong to different players');
            }

            const existing = steamMatch || discordMatch;
            if (existing) {
                const updates = {};
                if (!existing.steam_id && steamId) updates.steam_id = steamId;
                if (!existing.discord_id && discordId) updates.discord_id = discordId;
                if (!existing.steam_name && steamName) updates.steam_name = steamName;
                if (!existing.discord_name && discordName) updates.discord_name = discordName;
                const fields = Object.keys(updates);
                if (fields.length > 0) {
                    await this.db.run(
                        `UPDATE players SET ${fields.map(field => `"${field}" = ?`).join(', ')} WHERE id = ?`,
                        [...fields.map(field => updates[field]), existing.id]
                    );
                }
                return existing.id;
            }

            const result = await this.db.run(`
                INSERT INTO players (
                    steam_id, steam_name, discord_id, discord_name
                ) VALUES (?, ?, ?, ?)
            `, [steamId, steamName, discordId, discordName]);
            return result.lastID;
        });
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

    async getEngagementSpecies() {
        if (!this.db) throw new Error('Database has not been initialized');
        const rows = await this.db.all(`
            SELECT DISTINCT species
            FROM engagement_counts
            WHERE species != 'total'
            ORDER BY species COLLATE NOCASE
        `);
        return rows.map(row => row.species);
    }

    async getEngagementGraphData(species, since, until) {
        if (!this.db) throw new Error('Database has not been initialized');
        if (typeof species !== 'string' || !species.trim()) {
            throw new Error('species must be a non-empty string');
        }
        if (!Number.isFinite(Date.parse(since))) {
            throw new Error('since must be a valid timestamp');
        }
        if (!Number.isFinite(Date.parse(until))) {
            throw new Error('until must be a valid timestamp');
        }
        return this.db.all(`
            SELECT s.fetched_at AS sampled_at, COALESCE(c.count, 0) AS player_count
            FROM engagement_samples s
            LEFT JOIN engagement_counts c
                ON c.sample_id = s.id AND c.species = ?
            WHERE s.fetched_at >= ? AND s.fetched_at <= ?
            ORDER BY s.fetched_at ASC, s.id ASC
        `, [species, since, until]);
    }

    async getLatestEngagementSampleTimestamp() {
        if (!this.db) throw new Error('Database has not been initialized');
        const row = await this.db.get(
            'SELECT MAX(fetched_at) AS sampled_at FROM engagement_samples'
        );
        return row.sampled_at;
    }

    async getEngagementOverview() {
        if (!this.db) throw new Error('Database has not been initialized');
        const dataset = await this.db.get(`
            SELECT COUNT(*) AS sample_count, MIN(fetched_at) AS started_at
            FROM engagement_samples
        `);
        if (dataset.sample_count === 0) return { ...dataset, species: [] };

        const shares = await this.db.all(`
            SELECT c.species,
                SUM(CASE WHEN total.count = 0 THEN 0
                    ELSE 100.0 * c.count / total.count END) / ? AS average_share
            FROM engagement_counts c
            JOIN engagement_counts total
                ON total.sample_id = c.sample_id AND total.species = 'total'
            WHERE c.species != 'total'
            GROUP BY c.species
            ORDER BY average_share DESC, c.species COLLATE NOCASE
        `, [dataset.sample_count]);
        const dailyPeaks = await this.db.all(`
            WITH ranked_peaks AS (
                SELECT c.species, s.fetched_at,
                    ROW_NUMBER() OVER (
                        PARTITION BY c.species, DATE(s.fetched_at)
                        ORDER BY c.count DESC, s.fetched_at ASC, s.id ASC
                    ) AS rank
                FROM engagement_counts c
                JOIN engagement_samples s ON s.id = c.sample_id
                WHERE c.species != 'total'
            )
            SELECT species, fetched_at
            FROM ranked_peaks
            WHERE rank = 1
        `);
        const peakMinutes = new Map();
        for (const peak of dailyPeaks) {
            const time = new Date(peak.fetched_at);
            if (Number.isNaN(time.getTime())) continue;
            const angle = (time.getUTCHours() * 60 + time.getUTCMinutes()) * 2 * Math.PI / 1440;
            const current = peakMinutes.get(peak.species) ?? { x: 0, y: 0, count: 0, total: 0 };
            current.x += Math.cos(angle);
            current.y += Math.sin(angle);
            current.count++;
            current.total += time.getUTCHours() * 60 + time.getUTCMinutes();
            peakMinutes.set(peak.species, current);
        }

        return {
            ...dataset,
            species: shares.map(row => {
                const peaks = peakMinutes.get(row.species);
                let averagePeakMinute = null;
                if (peaks) {
                    if (Math.hypot(peaks.x, peaks.y) < 1e-8) {
                        averagePeakMinute = Math.round(peaks.total / peaks.count) % 1440;
                    } else {
                        const angle = Math.atan2(peaks.y, peaks.x);
                        averagePeakMinute = Math.round(
                            ((angle + 2 * Math.PI) % (2 * Math.PI)) * 1440 / (2 * Math.PI)
                        ) % 1440;
                    }
                }
                return {
                    species: row.species,
                    average_share: row.average_share,
                    average_peak_minute: averagePeakMinute
                };
            })
        };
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

    async getRecordsSummary() {
        if (!this.db) throw new Error('Database has not been initialized');
        const counts = await this.db.get(`
            SELECT
                COUNT(*) AS player_count,
                (SELECT COUNT(*) FROM notes WHERE is_positive = 1) AS positive_note_count,
                (SELECT COUNT(*) FROM notes WHERE is_positive = 0) AS negative_note_count
            FROM players
        `);
        const lastNoteAuthor = await this.db.get(`
            SELECT a.discord_displayname, a.discord_username
            FROM notes n
            JOIN note_authors a ON a.discord_id = n.author_discord_id
            ORDER BY n.created_at DESC, n.id DESC
            LIMIT 1
        `);
        return { ...counts, lastNoteAuthor: lastNoteAuthor || null };
    }

    async searchPlayers(criteria) {
        if (!this.db) throw new Error('Database has not been initialized');
        if (!criteria || typeof criteria !== 'object') {
            throw new Error('Player search criteria are required');
        }
        const searchableFields = [
            ['steam_name', criteria.steamName],
            ['steam_id', criteria.steamId],
            ['discord_name', criteria.discordName],
            ['discord_id', criteria.discordId]
        ];
        const conditions = [];
        const parameters = [];
        for (const [column, rawValue] of searchableFields) {
            if (typeof rawValue !== 'string' || !rawValue.trim()) continue;
            conditions.push(`p."${column}" COLLATE NOCASE = ?`);
            parameters.push(rawValue.trim());
        }
        if (conditions.length === 0) {
            throw new Error('At least one player search field is required');
        }
        return this.db.all(`
            SELECT p.*,
                   (SELECT COUNT(*) FROM notes n WHERE n.recipient_id = p.id) AS note_count
            FROM players p
            WHERE ${conditions.join(' OR ')}
            ORDER BY p.steam_name COLLATE NOCASE, p.discord_name COLLATE NOCASE, p.id
        `, parameters);
    }

    async getPlayerProfile(playerId) {
        if (!this.db) throw new Error('Database has not been initialized');
        const id = Number(playerId);
        if (!Number.isSafeInteger(id) || id < 1) return null;
        const player = await this.db.get('SELECT * FROM players WHERE id = ?', [id]);
        if (!player) return null;

        const notes = await this.db.all(`
            SELECT n.id, n.author_discord_id, n.message, n.is_positive, n.created_at,
                   a.discord_displayname AS author_displayname,
                   a.discord_username AS author_username
            FROM notes n
            LEFT JOIN note_authors a ON a.discord_id = n.author_discord_id
            WHERE n.recipient_id = ?
            ORDER BY n.created_at DESC, n.id DESC
        `, [id]);
        const leaderboards = [];
        for (const source of PLAYER_LEADERBOARD_TABLES) {
            const detailColumn = source.detail
                ? `, "${source.detail}" AS detail`
                : '';
            const result = await this.db.get(`
                SELECT rank, "${source.value}" AS value${detailColumn}
                FROM "${source.table}"
                WHERE player_id = ?
            `, [id]);
            if (result) {
                leaderboards.push({
                    label: source.label,
                    format: source.format || 'number',
                    unit: source.unit || '',
                    ...result
                });
            }
        }
        return { player, notes, leaderboards };
    }

    async addNote({
        authorDiscordId,
        authorDisplayName,
        authorUsername,
        playerId,
        message,
        isPositive
    }) {
        if (!this.db) throw new Error('Database has not been initialized');
        const discordId = normalizeId(authorDiscordId);
        const id = Number(playerId);
        const note = typeof message === 'string' ? message.trim() : '';
        if (!discordId) throw new Error('A Discord author ID is required');
        if (!Number.isSafeInteger(id) || id < 1) throw new Error('A valid player ID is required');
        if (note.length < 1 || note.length > 300) {
            throw new Error('Notes must be between 1 and 300 characters');
        }
        if (typeof isPositive !== 'boolean') throw new Error('Note polarity must be positive or negative');

        return this.runTransaction(async () => {
            const player = await this.db.get('SELECT id FROM players WHERE id = ?', [id]);
            if (!player) throw new Error(`Player ${id} was not found`);
            await this.db.run(`
                INSERT INTO note_authors (
                    discord_id, discord_displayname, discord_username, last_note_at
                ) VALUES (?, ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(discord_id) DO UPDATE SET
                    discord_displayname = excluded.discord_displayname,
                    discord_username = excluded.discord_username,
                    last_note_at = CURRENT_TIMESTAMP
            `, [
                discordId,
                authorDisplayName || null,
                authorUsername || null
            ]);
            const result = await this.db.run(`
                INSERT INTO notes (
                    author_discord_id, recipient_id, message, is_positive
                ) VALUES (?, ?, ?, ?)
            `, [discordId, id, note, Number(isPositive)]);
            return result.lastID;
        });
    }

    async deleteNote(noteId, requesterDiscordId, canModerate = false, recipientId = null) {
        if (!this.db) throw new Error('Database has not been initialized');
        const id = Number(noteId);
        const requesterId = normalizeId(requesterDiscordId);
        if (!Number.isSafeInteger(id) || id < 1 || !requesterId) return false;

        return this.runTransaction(async () => {
            const note = await this.db.get(`
                SELECT author_discord_id, recipient_id
                FROM notes
                WHERE id = ?
            `, [id]);
            if (!note
                || (recipientId !== null && note.recipient_id !== Number(recipientId))
                || (!canModerate && note.author_discord_id !== requesterId)) {
                return false;
            }
            await this.db.run('DELETE FROM notes WHERE id = ?', [id]);
            return true;
        });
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
