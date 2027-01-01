const API_BASE_URL = 'https://api.nerfofficial.org/';
const LEADERBOARD_LIMIT = 500;
const HOUR_MS = 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 60_000;

const SOURCES = [
    {
        key: 'kills_alltime',
        path: 'api/leaderboards/kills?type=all_time&limit=500',
        nameType: 'steam',
        numericFields: { kills: 'kills', deaths: 'deaths' },
        textFields: { favorite_dino: 'favoriteDino' }
    },
    {
        key: 'kills_monthly',
        path: 'api/leaderboards/kills?type=monthly&limit=500',
        nameType: 'steam',
        numericFields: { kills: 'kills', deaths: 'deaths' },
        textFields: { favorite_dino: 'favoriteDino' }
    },
    {
        key: 'kd_alltime',
        path: 'api/leaderboards/kd?type=all_time&limit=500',
        nameType: 'steam',
        numericFields: { kd: 'kdRatio' },
        decimalFields: new Set(['kd'])
    },
    {
        key: 'kd_monthly',
        path: 'api/leaderboards/kd?type=monthly&limit=500',
        nameType: 'steam',
        numericFields: { kd: 'kdRatio' },
        decimalFields: new Set(['kd'])
    },
    {
        key: 'nesting_alltime',
        path: 'api/leaderboards/nesting?type=all_time&limit=500',
        nameType: 'discord',
        numericFields: {
            babies: 'babies',
            points: 'points',
            most_nested_count: 'mostNestedCount'
        },
        textFields: { most_nested_dino: 'mostNestedDino' }
    },
    {
        key: 'nesting_weekly',
        path: 'api/leaderboards/nesting?type=weekly&limit=500',
        nameType: 'discord',
        numericFields: {
            babies: 'babies',
            points: 'points',
            most_nested_count: 'mostNestedCount'
        },
        textFields: { most_nested_dino: 'mostNestedDino' }
    },
    {
        key: 'playtime_alltime',
        path: 'api/leaderboards/playtime?type=all_time&limit=500',
        nameType: 'discord',
        numericFields: { minutes: 'totalMinutes' },
        decimalFields: new Set(['minutes'])
    },
    {
        key: 'playtime_weekly',
        path: 'api/leaderboards/playtime?type=weekly&limit=500',
        nameType: 'discord',
        numericFields: { minutes: 'totalMinutes' },
        decimalFields: new Set(['minutes'])
    },
    {
        key: 'survival_alltime',
        path: 'api/leaderboards/survival?type=all_time&limit=500',
        nameType: 'steam',
        numericFields: { survival_minutes: 'survivalMinutes' },
        textFields: { dino_type: 'dinoType' }
    },
    {
        key: 'survival_weekly',
        path: 'api/leaderboards/survival?type=weekly&limit=500',
        nameType: 'steam',
        numericFields: { survival_minutes: 'survivalMinutes' },
        textFields: { dino_type: 'dinoType' }
    },
    {
        key: 'meat',
        path: 'api/leaderboards/meat?limit=500',
        nameType: 'discord',
        numericFields: { meat: 'meat' }
    },
    {
        key: 'bones',
        path: 'api/leaderboards/bones?limit=500',
        nameType: 'discord',
        numericFields: { bones: 'bones' }
    }
];

const sourceByKey = new Map(SOURCES.map(source => [source.key, source]));
const sourceRefreshes = new Map();

function normalizeId(value) {
    if (value === null || value === undefined) return null;
    const id = String(value).trim();
    return id && !['none', 'null', 'undefined'].includes(id.toLowerCase()) ? id : null;
}

function getDiscordIdFromAvatar(avatarUrl) {
    if (typeof avatarUrl !== 'string') return null;
    return avatarUrl.match(/\/avatars\/(\d+)(?:\/|$)/)?.[1] ?? null;
}

function numericValue(value, label, allowDecimal = false) {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0 || (!allowDecimal && !Number.isInteger(number))) {
        throw new Error(`Invalid ${label} value from Nerf API`);
    }
    return number;
}

function textValue(value, label) {
    if (typeof value !== 'string' || !value.trim()) {
        throw new Error(`Invalid ${label} value from Nerf API`);
    }
    return value.trim();
}

function normalizeLeaderboardRow(source, row, index) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
        throw new Error(`${source.key} leaderboard row ${index + 1} is invalid`);
    }
    const name = textValue(row.playerName, `${source.key} player name`);
    const rank = numericValue(row.rank, `${source.key} rank`);
    if (rank < 1) throw new Error(`Invalid ${source.key} rank value from Nerf API`);

    const values = { rank };
    for (const [field, apiField] of Object.entries(source.numericFields ?? {})) {
        values[field] = numericValue(
            row[apiField],
            `${source.key} ${field}`,
            source.decimalFields?.has(field) ?? false
        );
    }
    for (const [field, apiField] of Object.entries(source.textFields ?? {})) {
        values[field] = textValue(row[apiField], `${source.key} ${field}`);
    }

    const avatar = typeof row.discordAvatar === 'string' ? row.discordAvatar : null;
    const discordId = normalizeId(row.discordId) || getDiscordIdFromAvatar(avatar);
    const player = {
        steam_id: normalizeId(row.steamId),
        steam_name: source.nameType === 'steam' ? name : null,
        discord_id: discordId,
        discord_name: source.nameType === 'discord' ? name : null,
        discord_avatar_url: avatar
    };
    return { name_type: source.nameType, player, values };
}

async function fetchJson(path, label) {
    const response = await fetch(new URL(path, API_BASE_URL), {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });
    if (!response.ok) throw new Error(`${label} returned HTTP ${response.status}`);
    return response.json();
}

async function fetchLeaderboard(source) {
    const payload = await fetchJson(source.path, `${source.key} leaderboard`);
    if (payload?.success !== true || !Array.isArray(payload.leaderboard)) {
        throw new Error(`${source.key} leaderboard returned an invalid response`);
    }
    return payload.leaderboard
        .slice(0, LEADERBOARD_LIMIT)
        .map((row, index) => normalizeLeaderboardRow(source, row, index));
}

async function fetchPopulationSnapshot() {
    const payload = await fetchJson(
        'api/population-control?server=eu',
        'Population endpoint'
    );
    if (!Array.isArray(payload?.populations)) {
        throw new Error('Population endpoint returned an invalid populations array');
    }
    return {
        total: numericValue(payload.total, 'total population'),
        populations: payload.populations.map(population => ({
            species: textValue(population?.species, 'population species'),
            count: numericValue(population?.count, `${population?.species} population`)
        }))
    };
}

async function fetchPopulationCounts() {
    const snapshot = await fetchPopulationSnapshot();
    return new Map(snapshot.populations.map(item => [item.species, item.count]));
}

async function refreshOneSource(db, source) {
    const activeRefresh = sourceRefreshes.get(source.key);
    if (activeRefresh) return activeRefresh;

    const refresh = (async () => {
        const entries = await fetchLeaderboard(source);
        const refreshedAt = new Date().toISOString();
        const count = await db.replaceLeaderboard(source.key, entries, refreshedAt);
        console.log(`[Nerf API] Refreshed ${source.key}: ${count} rows.`);
        return count;
    })();
    sourceRefreshes.set(source.key, refresh);
    try {
        return await refresh;
    } finally {
        if (sourceRefreshes.get(source.key) === refresh) {
            sourceRefreshes.delete(source.key);
        }
    }
}

async function refreshDatabase(db, sourceKey = null) {
    const sources = sourceKey
        ? [sourceByKey.get(sourceKey)].filter(Boolean)
        : SOURCES;
    if (sourceKey && sources.length === 0) {
        throw new Error(`Invalid leaderboard source: ${sourceKey}`);
    }

    const tasks = sources.map(source => refreshOneSource(db, source));
    const includesPopulation = sourceKey === null;
    if (includesPopulation) {
        tasks.push((async () => {
            const snapshot = await fetchPopulationSnapshot();
            await db.saveEngagementSample(snapshot, new Date().toISOString());
            console.log('[Nerf API] Saved population and species counts.');
        })());
    }

    const results = await Promise.allSettled(tasks);
    const updatedSources = [];
    const failedSources = [];
    results.forEach((result, index) => {
        const key = index < sources.length ? sources[index].key : 'population';
        if (result.status === 'fulfilled') {
            if (key !== 'population') updatedSources.push(key);
        } else {
            failedSources.push(key);
            console.error(`[Nerf API] Could not refresh ${key}; keeping the previous data:`, result.reason);
        }
    });
    return { updatedSources, failedSources };
}

function millisecondsUntilNextHour() {
    return HOUR_MS - (Date.now() % HOUR_MS);
}

function startScheduledRefresh(db, {
    refreshImmediately = true,
    onRefresh = null
} = {}) {
    let stopped = false;
    let timer;
    let refreshInProgress = false;

    const refresh = async () => {
        if (refreshInProgress) {
            console.warn('[Nerf API] Previous hourly refresh is still running; skipping this tick.');
            return;
        }
        refreshInProgress = true;
        try {
            try {
                await refreshDatabase(db);
            } catch (error) {
                console.error('[Nerf API] Hourly refresh failed:', error);
                return;
            }
            try {
                if (onRefresh) await onRefresh();
            } catch (error) {
                console.error('[Leaderboard] Post-refresh publish failed:', error);
            }
        } finally {
            refreshInProgress = false;
        }
    };
    const scheduleNext = () => {
        if (stopped) return;
        timer = setTimeout(() => {
            scheduleNext();
            void refresh();
        }, millisecondsUntilNextHour());
    };

    if (refreshImmediately) void refresh();
    scheduleNext();
    return () => {
        stopped = true;
        clearTimeout(timer);
    };
}

module.exports = {
    fetchPopulationCounts,
    fetchPopulationSnapshot,
    getDiscordIdFromAvatar,
    refreshDatabase,
    startScheduledRefresh
};
