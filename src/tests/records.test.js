const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const {
    createMainComponents,
    createMainEmbed,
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
    assert.match(embed.description, /Luka Jacobsen/);
    assert.match(embed.fields[0].value, /\+ Positive: 12/);
    assert.match(embed.fields[0].value, /- Negative: 102/);
    assert.match(embed.fields[1].value, /255,321 players/);
    assert.deepEqual(
        createMainComponents()[0].toJSON().components.map(component => component.label),
        ['Lookup a Player', 'Write a Note', 'Delete a Note']
    );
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
