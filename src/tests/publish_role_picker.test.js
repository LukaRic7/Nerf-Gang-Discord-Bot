const test = require('node:test');
const assert = require('node:assert/strict');
const { ButtonStyle } = require('discord.js');
const {
    ROLE_PICKER_SPECIES,
    createRolePickerEmbed,
    createRolePickerComponents,
    handleRolePickerInteraction
} = require('../scripts/publish_role_picker');

test('role picker embed and species lists match all configured categories', () => {
    assert.equal(createRolePickerEmbed().data.title, 'Role Picker');
    assert.equal(ROLE_PICKER_SPECIES.Carnivores.length, 12);
    assert.equal(ROLE_PICKER_SPECIES.Herbivores.length, 9);
    assert.equal(ROLE_PICKER_SPECIES.Omnivores.length, 3);
});

test('role picker components have valid Discord button rows', () => {
    const rows = createRolePickerComponents();
    assert.equal(rows.length, 5);
    assert.ok(rows.length <= 5);
    for (const row of rows) {
        assert.ok(row.components.length <= 5);
    }

    const customIds = rows.flatMap(row => row.components.map(button => button.data.custom_id));
    assert.equal(customIds.length, 24);
    assert.ok(customIds.includes('role-picker:1585633431289602088'));
    assert.ok(customIds.includes('role-picker:1585635621102162101'));
    assert.ok(customIds.includes('role-picker:1585635722189086750'));
});

test('role picker uses category colors and server emoji IDs', () => {
    const guild = {
        emojis: {
            cache: {
                find: predicate => predicate({ id: '123456789', name: 'Tyrannosaurus' })
                    ? { id: '123456789', name: 'Tyrannosaurus' }
                    : null
            }
        }
    };
    const rows = createRolePickerComponents(guild);
    const buttons = rows.flatMap(row => row.components);
    const carnivoreIds = new Set(ROLE_PICKER_SPECIES.Carnivores.map(([, roleId]) => `role-picker:${roleId}`));
    const herbivoreIds = new Set(ROLE_PICKER_SPECIES.Herbivores.map(([, roleId]) => `role-picker:${roleId}`));
    const omnivoreIds = new Set(ROLE_PICKER_SPECIES.Omnivores.map(([, roleId]) => `role-picker:${roleId}`));

    assert.ok(buttons.filter(button => carnivoreIds.has(button.data.custom_id))
        .every(button => button.data.style === ButtonStyle.Danger));
    assert.ok(buttons.filter(button => herbivoreIds.has(button.data.custom_id))
        .every(button => button.data.style === ButtonStyle.Success));
    assert.ok(buttons.filter(button => omnivoreIds.has(button.data.custom_id))
        .every(button => button.data.style === ButtonStyle.Primary));
    const tyrannosaurus = buttons.find(button => button.data.label === 'Tyrannosaurus');
    assert.equal(tyrannosaurus.data.emoji.id, '123456789');
});

test('role picker button toggles a configured role', async () => {
    let added = null;
    let removed = null;
    let deferred = false;
    const roleCache = new Map([['existing-role', {}]]);
    const interaction = {
        isButton: () => true,
        customId: 'role-picker:1585633431289602088',
        deferred: false,
        replied: false,
        deferUpdate: async () => { deferred = true; interaction.deferred = true; },
        member: {
            roles: {
                cache: roleCache,
                add: async roleId => { added = roleId; roleCache.set(roleId, {}); },
                remove: async roleId => { removed = roleId; roleCache.delete(roleId); }
            }
        }
    };

    assert.equal(await handleRolePickerInteraction(interaction), true);
    assert.equal(deferred, true);
    assert.equal(added, '1585633431289602088');

    roleCache.set('1585633431289602088', {});
    interaction.deferred = false;
    interaction.replied = false;
    assert.equal(await handleRolePickerInteraction(interaction), true);
    assert.equal(removed, '1585633431289602088');
});
