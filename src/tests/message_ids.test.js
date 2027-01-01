const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const {
    readStoredMessageIds,
    storeMessageIds
} = require('../utils/message_ids');

test('leaderboard and role-picker IDs share one persistent JSON file', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nerf-message-ids-'));
    const messageIdsPath = path.join(directory, 'message_ids.json');
    const previousMessageIdsPath = process.env.MESSAGE_IDS_FILE;
    const previousKillsMessageId = process.env.KILLS_LEADERBOARD_MESSAGE_ID;

    try {
        process.env.MESSAGE_IDS_FILE = messageIdsPath;
        process.env.KILLS_LEADERBOARD_MESSAGE_ID = 'legacy-env-id';
        fs.writeFileSync(
            path.join(directory, 'leaderboard_message_ids.json'),
            JSON.stringify({ kills_leaderboard_message_id: 'legacy-file-id' })
        );
        fs.writeFileSync(
            path.join(directory, 'role_picker_message_id.json'),
            JSON.stringify({ role_picker_message_id: 'legacy-role-id' })
        );
        assert.deepEqual(readStoredMessageIds(), {});

        storeMessageIds({ kills_leaderboard_message_id: 'kills-message' });
        storeMessageIds({ role_picker_message_id: 'role-message' });

        assert.deepEqual(readStoredMessageIds(), {
            kills_leaderboard_message_id: 'kills-message',
            role_picker_message_id: 'role-message'
        });
        assert.deepEqual(
            fs.readdirSync(directory),
            ['message_ids.json']
        );
    } finally {
        if (previousMessageIdsPath === undefined) delete process.env.MESSAGE_IDS_FILE;
        else process.env.MESSAGE_IDS_FILE = previousMessageIdsPath;
        if (previousKillsMessageId === undefined) delete process.env.KILLS_LEADERBOARD_MESSAGE_ID;
        else process.env.KILLS_LEADERBOARD_MESSAGE_ID = previousKillsMessageId;
        fs.rmSync(directory, { recursive: true, force: true });
    }
});
