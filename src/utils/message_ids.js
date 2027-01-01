const fs = require('node:fs');
const path = require('node:path');

function getMessageIdsFilePath() {
    if (process.env.MESSAGE_IDS_FILE) return process.env.MESSAGE_IDS_FILE;
    return fs.existsSync('/app/data')
        ? '/app/data/message_ids.json'
        : path.join(process.cwd(), 'data', 'message_ids.json');
}

function readJsonFile(filePath) {
    try {
        const value = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new Error(`Message ID file must contain a JSON object: ${filePath}`);
        }
        return value;
    } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
    }
}

function readStoredMessageIds() {
    return readJsonFile(getMessageIdsFilePath()) || {};
}

function storeMessageIds(updates) {
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
        throw new Error('Message IDs must be stored as a JSON object');
    }
    const filePath = getMessageIdsFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(
        filePath,
        `${JSON.stringify({ ...readStoredMessageIds(), ...updates }, null, 2)}\n`
    );

    for (const legacyFile of [
        path.join(path.dirname(filePath), 'leaderboard_message_ids.json'),
        path.join(path.dirname(filePath), 'role_picker_message_id.json')
    ]) {
        try {
            fs.unlinkSync(legacyFile);
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
        }
    }
}

module.exports = {
    getMessageIdsFilePath,
    readStoredMessageIds,
    storeMessageIds
};
