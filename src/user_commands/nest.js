const {
    ActionRowBuilder,
    AttachmentBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    InteractionContextType,
    MessageFlags,
    SlashCommandBuilder
} = require('discord.js');
const {
    ROLE_PICKER_SPECIES
} = require('../scripts/publish_role_picker.js');
const coords = require('./coords.js');

const COMPONENT_PREFIX = 'nest:';
const NEST_IMAGE_NAME = 'world-map.jpg';
const nestSessions = new Map();
const nestUpdateQueues = new Map();

const SPECIES = Object.values(ROLE_PICKER_SPECIES).flat();

function getDisplayName(interaction) {
    return interaction.member?.displayName
        || interaction.member?.nick
        || interaction.user?.globalName
        || interaction.user?.username
        || 'Unknown User';
}

function getSpecies(name) {
    return SPECIES.find(([speciesName]) => speciesName === name) || null;
}

function createNestEmbed(session) {
    const reservationValue = session.reservations.size
        ? [...session.reservations.values()].map(name => `- ${name}`).join('\n')
        : '*No reservations*';

    let description = `**Species:** <@&${session.roleId}>\n`
        + `**Ready:** <t:${session.readyUnix}:R>\n`
        + `**Code:** \`${session.nestCode}\``;
    if (session.extraNote) description += `\n\n${session.extraNote}`;

    const speciesEmoji = session.speciesEmoji?.toString() || `:${session.speciesName}:`;
    const embed = new EmbedBuilder()
        .setColor(0x3498db)
        .setTitle(`🪹 ${session.displayName} is Nesting! ${speciesEmoji}`)
        .setDescription(description)
        .addFields({
            name: ':pencil: Egg Reservation List',
            value: reservationValue,
            inline: false
        });

    if (session.coordinates) embed.setImage(`attachment://${NEST_IMAGE_NAME}`);
    return embed;
}

function createNestComponents(session) {
    const reserve = new ButtonBuilder()
        .setCustomId(`${COMPONENT_PREFIX}reserve`)
        .setLabel('Reserve Egg')
        .setStyle(ButtonStyle.Success)
        .setEmoji('🥚');
    const cancel = new ButtonBuilder()
        .setCustomId(`${COMPONENT_PREFIX}cancel`)
        .setLabel('Cancel Reservation')
        .setStyle(ButtonStyle.Danger)
        .setEmoji('🍳');

    return [new ActionRowBuilder({ components: [reserve, cancel] })];
}

async function expireNestSession(messageId) {
    const session = nestSessions.get(messageId);
    if (!session) return;

    session.active = false;
    nestSessions.delete(messageId);
    const removeButtons = () => session.message.edit({ components: [] });
    const previousUpdate = nestUpdateQueues.get(messageId) || Promise.resolve();
    const expiryUpdate = previousUpdate.then(removeButtons, removeButtons);
    nestUpdateQueues.set(messageId, expiryUpdate);

    try {
        await expiryUpdate;
    } finally {
        if (nestUpdateQueues.get(messageId) === expiryUpdate) {
            nestUpdateQueues.delete(messageId);
        }
    }
}

async function handleInteraction(interaction) {
    if (!interaction.isButton()) return false;
    if (!interaction.customId?.startsWith(COMPONENT_PREFIX)) return false;

    const [, action] = interaction.customId.split(':');
    if (action !== 'reserve' && action !== 'cancel') return false;

    const messageId = interaction.message?.id;
    const session = nestSessions.get(messageId);
    if (!session?.active) {
        if (!interaction.deferred && !interaction.replied) {
            await interaction.reply({
                content: 'This nest reservation session has expired.',
                flags: MessageFlags.Ephemeral
            });
        }
        return true;
    }

    await interaction.deferUpdate();
    const updateReservations = async () => {
        if (!session.active) return;

        if (action === 'reserve') {
            session.reservations.set(interaction.user.id, getDisplayName(interaction));
        } else {
            session.reservations.delete(interaction.user.id);
        }

        await session.message.edit({
            embeds: [createNestEmbed(session)],
            components: createNestComponents(session)
        });
    };
    const previousUpdate = nestUpdateQueues.get(messageId) || Promise.resolve();
    const currentUpdate = previousUpdate.then(updateReservations, updateReservations);
    nestUpdateQueues.set(messageId, currentUpdate);

    try {
        await currentUpdate;
    } finally {
        if (nestUpdateQueues.get(messageId) === currentUpdate) {
            nestUpdateQueues.delete(messageId);
        }
    }
    return true;
}

const speciesChoices = SPECIES.map(([name]) => ({ name, value: name }));

module.exports = {
    SPECIES,
    data: new SlashCommandBuilder()
        .setName('nest')
        .setDescription('Create a nest and egg reservation post.')
        .addStringOption(option => {
            option
                .setName('species')
                .setDescription('The species that is nesting.')
                .setRequired(true);
            for (const choice of speciesChoices) option.addChoices(choice);
            return option;
        })
        .addIntegerOption(option => option
            .setName('minuntilready')
            .setDescription('Minutes until the nest is ready.')
            .setRequired(true)
            .setMinValue(0)
            .setMaxValue(20)
        )
        .addStringOption(option => option
            .setName('nestcode')
            .setDescription('The four-letter nest code.')
            .setRequired(true)
        )
        .addStringOption(option => option
            .setName('coordinates')
            .setDescription('Paste Z, X, Y coordinates from ingame.')
            .setRequired(false)
        )
        .addStringOption(option => option
            .setName('extranote')
            .setDescription('An optional note for the nest.')
            .setRequired(false)
            .setMinLength(1)
            .setMaxLength(300)
        )
        .setContexts(
            InteractionContextType.BotDM,
            InteractionContextType.PrivateChannel,
            InteractionContextType.Guild
        ),

    async execute(interaction) {
        const speciesName = interaction.options.getString('species', true);
        const species = getSpecies(speciesName);
        if (!species) {
            const embed = new EmbedBuilder()
                .setColor(0xff0000)
                .setTitle('Invalid species')
                .setDescription('Choose a species from the available list.');
            return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
        }

        const minutesUntilReady = interaction.options.getInteger('minuntilready', true);
        if (!Number.isInteger(minutesUntilReady) || minutesUntilReady < 0 || minutesUntilReady > 20) {
            const embed = new EmbedBuilder()
                .setColor(0xff0000)
                .setTitle('Invalid ready time')
                .setDescription('Minutes until ready must be from 0 to 20.');
            return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
        }

        const nestCode = interaction.options.getString('nestcode', true).toUpperCase();
        if (!/^[A-Z]{4}$/.test(nestCode)) {
            const embed = new EmbedBuilder()
                .setColor(0xff0000)
                .setTitle('Invalid nest code')
                .setDescription('The nest code must contain exactly four letters.');
            return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
        }

        const coordinateInput = interaction.options.getString('coordinates', false);
        let coordinates = null;
        if (coordinateInput) {
            coordinates = coords.parseCoordinates(coordinateInput);
            if (!coordinates) {
                const embed = new EmbedBuilder()
                    .setColor(0xff0000)
                    .setTitle('Invalid coordinates')
                    .setDescription('Could not parse those coordinates. Paste Z, X, Y coordinates, for example: `123,123.123, -456,456.456, 789,789.789`.');
                return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
            }
            if (coordinates.x < -502000 || coordinates.x > 602000
                || coordinates.z < -607000 || coordinates.z > 512000) {
                const embed = new EmbedBuilder()
                    .setColor(0xff0000)
                    .setTitle('Coordinates outside the map')
                    .setDescription('The X or Z coordinate is outside the world map bounds.');
                return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
            }
        }

        const extraNote = interaction.options.getString('extranote', false) || null;
        if (extraNote && (extraNote.length < 1 || extraNote.length > 300)) {
            const embed = new EmbedBuilder()
                .setColor(0xff0000)
                .setTitle('Invalid extra note')
                .setDescription('The extra note must be from 1 to 300 characters.');
            return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
        }

        await interaction.deferReply();
        const now = Date.now();
        const session = {
            messageId: null,
            active: true,
            displayName: getDisplayName(interaction),
            speciesName,
            roleId: species[1],
            speciesEmoji: interaction.guild?.emojis?.cache?.find(emoji => emoji.name === speciesName) || null,
            readyUnix: Math.floor((now + minutesUntilReady * 60 * 1000) / 1000),
            nestCode,
            extraNote,
            coordinates,
            reservations: new Map()
        };

        const payload = {
            embeds: [createNestEmbed(session)],
            components: createNestComponents(session)
        };
        if (coordinates) {
            const image = await coords.renderMap([{
                displayName: session.displayName,
                coordinates
            }]);
            payload.files = [new AttachmentBuilder(image, { name: NEST_IMAGE_NAME })];
        }

        const message = await interaction.editReply(payload);
        session.messageId = message.id;
        session.message = message;
        nestSessions.set(message.id, session);

        const expiryTimer = setTimeout(() => {
            expireNestSession(message.id).catch(error => {
                console.error(`[Commands] Failed to expire /nest reservation ${message.id}:`, error);
            });
        }, minutesUntilReady * 60 * 1000 + 10 * 60 * 1000);
        expiryTimer.unref();
        return message;
    },

    handleInteraction,
    expireNestSession,
    createNestEmbed,
    createNestComponents,
    getSpecies
};