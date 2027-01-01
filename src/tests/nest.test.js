const assert = require('node:assert/strict');
const test = require('node:test');
const { ButtonStyle } = require('discord.js');
const command = require('../user_commands/nest');

function createOptions(values) {
    return {
        getString(name, required) {
            if (Object.prototype.hasOwnProperty.call(values, name)) return values[name];
            if (required) throw new Error(`Missing required option ${name}`);
            return null;
        },
        getInteger(name, required) {
            if (Object.prototype.hasOwnProperty.call(values, name)) return values[name];
            if (required) throw new Error(`Missing required option ${name}`);
            return null;
        }
    };
}

test('nest command contains all configured species and valid constraints', () => {
    const data = command.data.toJSON();
    const species = data.options.find(option => option.name === 'species');
    const minutes = data.options.find(option => option.name === 'minuntilready');
    const extraNote = data.options.find(option => option.name === 'extranote');

    assert.equal(species.choices.length, 24);
    assert.equal(minutes.min_value, 0);
    assert.equal(minutes.max_value, 20);
    assert.equal(extraNote.min_length, 1);
    assert.equal(extraNote.max_length, 300);
});

test('nest creates an embed, reservation buttons, and uppercase code', async () => {
    let response;
    const message = {
        id: 'nest-message',
        edit: async payload => { response = payload; }
    };
    await command.execute({
        options: createOptions({
            species: 'Tyrannosaurus',
            minuntilready: 7,
            nestcode: 'abCd',
            coordinates: null,
            extranote: 'Bring a baby saddle.'
        }),
        user: { id: 'owner-1', username: 'OwnerOne' },
        member: { displayName: 'Owner One' },
        guild: {
            emojis: {
                cache: {
                    find: () => ({
                        name: 'Tyrannosaurus',
                        toString: () => '<:Tyrannosaurus:123456789>'
                    })
                }
            }
        },
        deferReply: async () => {},
        editReply: async payload => {
            response = payload;
            return message;
        }
    });

    const embed = response.embeds[0].data;
    assert.equal(embed.title, '🪹 Owner One is Nesting! <:Tyrannosaurus:123456789>');
    assert.match(embed.description, /\*\*Species:\*\* <@&1585635152359465000>/);
    assert.match(embed.description, /\*\*Ready:\*\* <t:\d+:R>/);
    assert.match(embed.description, /\*\*Code:\*\* `ABCD`/);
    assert.match(embed.description, /Bring a baby saddle\./);
    assert.equal(embed.fields[0].name, ':pencil: Egg Reservation List');
    assert.equal(embed.fields[0].value, '*No reservations*');

    const buttons = response.components[0].components;
    assert.equal(buttons[0].data.label, 'Reserve Egg');
    assert.equal(buttons[0].data.style, ButtonStyle.Success);
    assert.equal(buttons[1].data.label, 'Cancel Reservation');
    assert.equal(buttons[1].data.style, ButtonStyle.Danger);
});

test('nest reservation buttons update the same embed in first-added order', async () => {
    let response;
    const message = {
        id: 'reservation-message',
        edit: async payload => { response = payload; }
    };
    await command.execute({
        options: createOptions({
            species: 'Maiasaura',
            minuntilready: 0,
            nestcode: 'EGGA',
            coordinates: null,
            extranote: null
        }),
        user: { id: 'owner', username: 'Owner' },
        member: { displayName: 'Owner' },
        deferReply: async () => {},
        editReply: async payload => {
            response = payload;
            return message;
        }
    });

    let deferred = false;
    await command.handleInteraction({
        isButton: () => true,
        customId: 'nest:reserve',
        message,
        user: { id: 'person-1', username: 'PersonOne' },
        member: { displayName: 'Person One' },
        deferred: false,
        replied: false,
        deferUpdate: async () => { deferred = true; }
    });
    assert.equal(deferred, true);
    assert.equal(response.embeds[0].data.fields[0].value, '- Person One');

    await command.handleInteraction({
        isButton: () => true,
        customId: 'nest:reserve',
        message,
        user: { id: 'person-2', username: 'PersonTwo' },
        member: { displayName: 'Person Two' },
        deferred: false,
        replied: false,
        deferUpdate: async () => {}
    });
    assert.equal(response.embeds[0].data.fields[0].value, '- Person One\n- Person Two');

    await command.handleInteraction({
        isButton: () => true,
        customId: 'nest:cancel',
        message,
        user: { id: 'person-1', username: 'PersonOne' },
        member: { displayName: 'Person One' },
        deferred: false,
        replied: false,
        deferUpdate: async () => {}
    });
    assert.equal(response.embeds[0].data.fields[0].value, '- Person Two');

    await command.expireNestSession('reservation-message');
    assert.deepEqual(response.components, []);
});
