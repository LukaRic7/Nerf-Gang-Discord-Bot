const fs = require('node:fs');
const path = require('node:path');
const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder
} = require('discord.js');

// Edit these lists to add or remove dinosaur role buttons.
const ROLE_PICKER_SPECIES = {
    Carnivores: [
        ['Allosaurus', '1585633431289602088'],
        ['Austroraptor', '1585634785194156124'],
        ['Baryonyx', '1585634843616739368'],
        ['Carnotaurus', '1585634875522687046'],
        ['Ceratosaurus', '1585634905813942352'],
        ['Deinosuchus', '1585634932737179758'],
        ['Dilophosaurus', '1585634965624725534'],
        ['Herrerasaurus', '1585635002035736587'],
        ['Omniraptor', '1585635068179906641'],
        ['Pteranodon', '1585635096990584883'],
        ['Troodon', '1585635126879195166'],
        ['Tyrannosaurus', '1585635152359465000']
    ],
    Herbivores: [
        ['Diabloceratops', '1585635185578352771'],
        ['Dryosaurus', '1585635354827038780'],
        ['Hypsilophodon', '1585635409029767301'],
        ['Kentrosaurus', '1585635443339432016'],
        ['Maiasaura', '1585635473173520455'],
        ['Pachycephalosaurus', '1585635521332518993'],
        ['Stegosaurus', '1585635554760982619'],
        ['Tenontosaurus', '1585635587401064491'],
        ['Triceratops', '1585635621102162101']
    ],
    Omnivores: [
        ['Beipiaosaurus', '1585635651359866911'],
        ['Gallimimus', '1585635691168141444'],
        ['Oviraptor', '1585635722189086750']
    ]
};

const DEFAULT_GUILD_ID = '1578459431048581170';
const ROLE_PICKER_CHANNEL_ID = '1585636214239797379';
const ROLE_PICKER_CUSTOM_ID_PREFIX = 'role-picker:';

function getMessageIdFilePath() {
    if (process.env.ROLE_PICKER_MESSAGE_ID_FILE) return process.env.ROLE_PICKER_MESSAGE_ID_FILE;
    return fs.existsSync('/app/data')
        ? '/app/data/role_picker_message_id.json'
        : path.join(process.cwd(), 'data', 'role_picker_message_id.json');
}

function readStoredMessageId() {
    if (process.env.ROLE_PICKER_MESSAGE_ID) return process.env.ROLE_PICKER_MESSAGE_ID;
    try {
        const stored = JSON.parse(fs.readFileSync(getMessageIdFilePath(), 'utf8'));
        return stored.role_picker_message_id || null;
    } catch {
        return null;
    }
}

function storeMessageId(messageId) {
    const filePath = getMessageIdFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify({ role_picker_message_id: messageId }, null, 2)}\n`);
}

function createRolePickerEmbed() {
    return new EmbedBuilder()
        .setTitle('Role Picker')
        .setDescription(
            'Select the dinosaurs you want to be notified as when someone is nesting, '
            + 'or when another user mentions the role.'
        )
        .addFields(
            { name: 'Carnivores', value: ROLE_PICKER_SPECIES.Carnivores.map(([, roleId]) => `<@&${roleId}>`).join(' • '), inline: false },
            { name: 'Herbivores', value: ROLE_PICKER_SPECIES.Herbivores.map(([, roleId]) => `<@&${roleId}>`).join(' • '), inline: false },
            { name: 'Omnivores', value: ROLE_PICKER_SPECIES.Omnivores.map(([, roleId]) => `<@&${roleId}>`).join(' • '), inline: false }
        );
}

function createRolePickerComponents(guild = null) {
    const rows = [];
    const categories = [
        ['Carnivores', ROLE_PICKER_SPECIES.Carnivores, ButtonStyle.Danger],
        ['Herbivores', ROLE_PICKER_SPECIES.Herbivores, ButtonStyle.Success],
        ['Omnivores', ROLE_PICKER_SPECIES.Omnivores, ButtonStyle.Primary]
    ];
    const speciesWithStyles = categories.flatMap(([, species, style]) =>
        species.map(([name, roleId]) => [name, roleId, style])
    );

    for (let index = 0; index < speciesWithStyles.length; index += 5) {
        const row = new ActionRowBuilder();
        for (const [name, roleId, style] of speciesWithStyles.slice(index, index + 5)) {
            const button = new ButtonBuilder()
                .setCustomId(`${ROLE_PICKER_CUSTOM_ID_PREFIX}${roleId}`)
                .setLabel(name)
                .setStyle(style);

            const serverEmoji = guild?.emojis?.cache?.find(emoji => emoji.name === name);
            if (serverEmoji) button.setEmoji({ id: serverEmoji.id, name: serverEmoji.name });

            row.addComponents(button);
        }
        rows.push(row);
    }

    return rows;
}

async function publishRolePickerWithClient(client) {
    const guildId = process.env.GUILD_ID || DEFAULT_GUILD_ID;
    const guild = await client.guilds.fetch(guildId);
    const channel = await guild.channels.fetch(ROLE_PICKER_CHANNEL_ID);
    if (!channel?.isTextBased()) throw new Error(`Channel ${ROLE_PICKER_CHANNEL_ID} is not text-based`);

    const embed = createRolePickerEmbed();
    const components = createRolePickerComponents(guild);
    const messageId = readStoredMessageId();

    if (messageId) {
        try {
            const message = await channel.messages.fetch(messageId);
            await message.edit({ embeds: [embed], components });
            console.log(`[Role Picker] Edited message ${messageId}`);
            return messageId;
        } catch (error) {
            if (error.code !== 10008) console.error('[Role Picker] Failed to edit:', error);
        }
    }

    const message = await channel.send({ embeds: [embed], components });
    storeMessageId(message.id);
    console.log(`[Role Picker] Sent message ${message.id}`);
    return message.id;
}

async function handleRolePickerInteraction(interaction) {
    if (!interaction.isButton()) return false;
    if (!interaction.customId?.startsWith(ROLE_PICKER_CUSTOM_ID_PREFIX)) return false;

    const roleId = interaction.customId.slice(ROLE_PICKER_CUSTOM_ID_PREFIX.length);
    const isKnownRole = Object.values(ROLE_PICKER_SPECIES)
        .some(species => species.some(([, configuredRoleId]) => configuredRoleId === roleId));
    if (!isKnownRole) return true;

    if (!interaction.deferred && !interaction.replied) await interaction.deferUpdate();

    const member = interaction.member;
    if (!member?.roles) return true;
    if (member.roles.cache?.has(roleId)) {
        await member.roles.remove(roleId);
    } else {
        await member.roles.add(roleId);
    }
    return true;
}

module.exports = {
    DEFAULT_GUILD_ID,
    ROLE_PICKER_CHANNEL_ID,
    ROLE_PICKER_CUSTOM_ID_PREFIX,
    ROLE_PICKER_SPECIES,
    createRolePickerEmbed,
    createRolePickerComponents,
    handleRolePickerInteraction,
    publishRolePickerWithClient,
    readStoredMessageId,
    storeMessageId
};
