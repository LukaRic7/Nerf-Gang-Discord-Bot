const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const {
    createMainComponents,
    createMainEmbed,
    createPlayerEmbed,
    handleInteraction,
    publishRecordsEmbedWithClient
} = require('../scripts/records');

const summary = {
    player_count: 255321,
    positive_note_count: 12,
    negative_note_count: 102,
    lastNoteAuthor: {
        discord_displayname: 'Luka Jacobsen',
        discord_username: 'Luka'
    }
};

test('records overview shows database counts and the latest note author', () => {
    const embed = createMainEmbed(summary).toJSON();

    assert.equal(embed.title, '🗃️ Records - Diginal Notebook');
    assert.equal(embed.color, undefined);
    assert.match(embed.description, /Luka Jacobsen/);
    assert.match(embed.fields[0].value, /\+ Positive: 12/);
    assert.match(embed.fields[0].value, /- Negative: 102/);
    assert.match(embed.fields[1].value, /255,321 players/);
    assert.deepEqual(
        createMainComponents()[0].toJSON().components.map(component => component.label),
        ['Lookup a Player', 'Write a Note', 'Delete a Note']
    );
});

test('player profiles use compact identity, ordered leaderboard, and note layouts', () => {
    const embed = createPlayerEmbed({
        player: {
            steam_name: 'Popel',
            steam_id: '76561198930495122',
            discord_name: 'paranojid',
            discord_id: '1410675804907634698',
            discord_avatar_url: 'https://cdn.discordapp.com/avatars/user/avatar.png'
        },
        leaderboards: [
            { label: 'Kills — Monthly', rank: 423, value: 21, unit: 'kills' },
            { label: 'K/D — All-time', rank: 212, value: 2.21, format: 'ratio' },
            { label: 'Nesting — All-time', rank: 54, value: 2697, unit: 'points', detail: 1126 },
            { label: 'Playtime — Weekly', rank: 231, value: 78174, format: 'duration' },
            {
                label: 'Survival — All-time',
                rank: 204,
                value: 894,
                format: 'duration',
                detail: 'Pachycephalosaurus'
            },
            { label: 'Bones', rank: 23, value: 2123433, unit: 'bones' },
            { label: 'Meat', rank: 68, value: 13500, unit: 'meat' }
        ],
        notes: [{
            is_positive: 1,
            message: 'This is a positive note',
            created_at: '2027-01-01T08:15:00.000Z',
            author_displayname: 'Luka Jacobsen'
        }]
    }).toJSON();

    assert.equal(embed.title, '👤 Player Profile');
    assert.equal(
        embed.description.split('\n')[0],
        '**Steam:** Popel `76561198930495122`'
    );
    assert.equal(
        embed.description.split('\n')[1],
        '**Discord:** paranojid `1410675804907634698`'
    );
    const leaderboardLines = [
        '🪹 Nesting (All-time): **#54** - 2,697 points (1,126 babies)',
        '🔪 Kills (Monthly): **#423** - 21 kills',
        '⚔️ K/D (All-time): **#212** - 2.21',
        '⏱️ Playtime (Weekly): **#231** - 1,302h 54m',
        '🦖 Survival (All-time): **#204** - 14h 54m (Pachycephalosaurus)',
        '🦴 Bones: **#23** - 2,123,433 bones',
        '🥩 Meat: **#68** - 13,500 meat'
    ];
    let previousIndex = -1;
    for (const line of leaderboardLines) {
        const index = embed.description.indexOf(line);
        assert.ok(index > previousIndex, `Expected leaderboard line in order: ${line}`);
        previousIndex = index;
    }
    assert.equal(embed.thumbnail.url, 'https://cdn.discordapp.com/avatars/user/avatar.png');
    assert.equal(embed.fields[0].name, 'Note 1 - 01/01/2027 08:15 - Luka Jacobsen');
    assert.equal(embed.fields[0].value, '```diff\n+ This is a positive note\n```');
    assert.equal(embed.color, 0x5865F2);
});

test('writing for a missing player asks before creating and keeps the submitted identity and note', async () => {
    const criteria = {
        steamName: 'New Player',
        steamId: '76561198000000000',
        discordName: '',
        discordId: ''
    };
    let response;
    let playerCriteria;
    const database = {
        searchPlayers: async () => [],
        createPlayerFromRecords: async value => {
            playerCriteria = value;
            return 42;
        }
    };
    const submitInteraction = {
        customId: 'records:modal:write',
        user: { id: 'writer' },
        fields: {
            getTextInputValue: id => ({
                steam_name: criteria.steamName,
                steam_id: criteria.steamId,
                discord_name: '',
                discord_id: '',
                note: 'A note for the new player'
            })[id]
        },
        isButton: () => false,
        isModalSubmit: () => true,
        isStringSelectMenu: () => false,
        deferReply: async () => {},
        editReply: async value => { response = value; }
    };

    await handleInteraction(submitInteraction, database);
    assert.equal(response.embeds[0].data.title, 'Player Not Found');
    assert.equal(response.embeds[0].data.color, 0x5865F2);
    assert.match(response.embeds[0].data.description, /create a player with these details/);
    assert.equal(response.components[0].components[0].data.label, 'Yes, continue');

    const confirmInteraction = {
        customId: response.components[0].components[0].data.custom_id,
        user: { id: 'writer' },
        isButton: () => true,
        isModalSubmit: () => false,
        isStringSelectMenu: () => false,
        deferUpdate: async () => {},
        editReply: async value => { response = value; }
    };
    await handleInteraction(confirmInteraction, database);

    assert.deepEqual(playerCriteria, criteria);
    assert.match(response.embeds[0].data.description, /A note for the new player/);
    assert.equal(response.embeds[0].data.color, 0x5865F2);
    assert.equal(response.components[0].components.length, 2);
});

test('records search modals require at least one optional identity field and require a note when writing', async () => {
    for (const [action, expectedInputs] of [['lookup', 4], ['write', 5]]) {
        let modal;
        await handleInteraction({
            customId: `records:${action}`,
            isButton: () => true,
            showModal: async value => { modal = value.toJSON(); }
        }, {});

        assert.equal(modal.components.length, expectedInputs);
        assert.ok(modal.components.slice(0, 4).every(row => row.components[0].required === false));
        if (action === 'write') {
            assert.equal(modal.components[4].components[0].custom_id, 'note');
            assert.equal(modal.components[4].components[0].required, true);
            assert.equal(modal.components[4].components[0].max_length, 300);
        }
    }
});

test('multiple records matches show identifying details and per-player choices', async () => {
    let response;
    const players = [
        {
            id: 1,
            steam_name: 'Dave',
            steam_id: 'steam-1',
            discord_name: 'Dave#1000',
            discord_id: 'discord-1',
            note_count: 2
        },
        {
            id: 2,
            steam_name: 'Dave',
            steam_id: 'steam-2',
            discord_name: null,
            discord_id: null,
            note_count: 0
        }
    ];
    const interaction = {
        customId: 'records:modal:lookup',
        user: { id: 'requester' },
        fields: {
            getTextInputValue: id => ({
                steam_name: 'Dave',
                steam_id: '',
                discord_name: '',
                discord_id: ''
            })[id]
        },
        isButton: () => false,
        isModalSubmit: () => true,
        isStringSelectMenu: () => false,
        deferReply: async () => {},
        editReply: async value => { response = value; }
    };

    await handleInteraction(interaction, {
        searchPlayers: async () => players
    });

    assert.match(response.embeds[0].data.title, /Multiple players found \(2\)/);
    assert.match(response.embeds[0].data.description, /`S` means Steam name\/ID; `D` means Discord name\/ID/);
    assert.match(response.embeds[0].data.description, /steam-1/);
    assert.equal(response.embeds[0].data.color, 0x5865F2);
    assert.equal(response.components[0].components.length, 2);
    assert.match(response.components[0].components[0].data.label, /S: Dave \/ D: Dave#1000/);
    assert.match(response.components[0].components[1].data.label, /S: Dave \/ D: —/);
});

test('records overview creates once and edits the persisted message after restart', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nerf-records-message-'));
    const oldEnvironment = {
        GUILD_ID: process.env.GUILD_ID,
        RECORDS_CHANNEL_ID: process.env.RECORDS_CHANNEL_ID,
        MESSAGE_IDS_FILE: process.env.MESSAGE_IDS_FILE
    };
    const messageIdsPath = path.join(directory, 'message_ids.json');
    let message;
    let sends = 0;
    let edits = 0;
    const channel = {
        isTextBased: () => true,
        messages: {
            fetch: async id => {
                if (!message || message.id !== id) {
                    throw Object.assign(new Error('Unknown message'), { code: 10008 });
                }
                return message;
            }
        },
        send: async payload => {
            sends++;
            message = {
                id: 'records-message-id',
                edit: async editedPayload => {
                    edits++;
                    message.payload = editedPayload;
                    return message;
                },
                payload
            };
            return message;
        }
    };
    const client = {
        guilds: {
            fetch: async () => ({
                channels: { fetch: async () => channel }
            })
        }
    };

    try {
        process.env.GUILD_ID = 'guild';
        process.env.RECORDS_CHANNEL_ID = 'records-channel';
        process.env.MESSAGE_IDS_FILE = messageIdsPath;
        const database = { getRecordsSummary: async () => summary };

        assert.equal(await publishRecordsEmbedWithClient(client, database), 'records-message-id');
        assert.equal(JSON.parse(fs.readFileSync(messageIdsPath, 'utf8')).records_message_id, 'records-message-id');
        assert.equal(await publishRecordsEmbedWithClient(client, database), 'records-message-id');
        assert.equal(sends, 1);
        assert.equal(edits, 1);
    } finally {
        for (const [key, value] of Object.entries(oldEnvironment)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        fs.rmSync(directory, { recursive: true, force: true });
    }
});
