const test = require('node:test');
const assert = require('node:assert/strict');
const { getInteractionLog } = require('../utils/interaction_logger');

test('interaction log captures button action and actor context', () => {
    const interaction = {
        constructor: { name: 'ButtonInteraction' },
        user: { username: 'Example', id: 'user-1' },
        guildId: 'guild-1',
        channelId: 'channel-1',
        customId: 'role-picker:role-1',
        isChatInputCommand: () => false
    };

    assert.deepEqual(getInteractionLog(interaction), {
        type: 'ButtonInteraction',
        username: 'Example',
        userId: 'user-1',
        guildId: 'guild-1',
        channelId: 'channel-1',
        customId: 'role-picker:role-1'
    });
});

test('interaction log captures submitted modal field names without their contents', () => {
    const interaction = {
        constructor: { name: 'ModalSubmitInteraction' },
        user: { username: 'Example', id: 'user-1' },
        guildId: 'guild-1',
        channelId: 'channel-1',
        customId: 'records:modal:write',
        isChatInputCommand: () => false,
        isModalSubmit: () => true,
        fields: {
            fields: new Map([
                ['note', { customId: 'note', value: 'private note text' }]
            ])
        }
    };

    assert.deepEqual(getInteractionLog(interaction), {
        type: 'ModalSubmitInteraction',
        username: 'Example',
        userId: 'user-1',
        guildId: 'guild-1',
        channelId: 'channel-1',
        customId: 'records:modal:write',
        modalFields: ['note']
    });
});
