const {
    AttachmentBuilder,
    EmbedBuilder,
    InteractionContextType,
    MessageFlags,
    SlashCommandBuilder
} = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');
const { PNG } = require('pngjs');

const MAP_BOUNDS = {
    minY: -607000,
    maxY: 512000,
    minX: -502000,
    maxX: 602000
};

function parseCoordinateNumber(value) {
    const match = value.trim().match(/^([+-]?)(\d[\d.,]*)$/);
    if (!match) return null;

    const sign = match[1] === '-' ? -1 : 1;
    const number = match[2];
    const separators = [...number.matchAll(/[.,]/g)];
    if (separators.length === 0) return sign * Number(number);

    const separatorTypes = new Set(separators.map(separator => separator[0]));
    let decimalIndex = -1;

    if (separatorTypes.size > 1) {
        decimalIndex = separators[separators.length - 1].index;
    } else {
        const separator = separators[0][0];
        const groups = number.split(separator);
        const allThousands = groups.length > 1
            && groups.slice(1).every(group => group.length === 3);
        if (!allThousands) decimalIndex = separators[separators.length - 1].index;
    }

    const integerPart = decimalIndex === -1 ? number : number.slice(0, decimalIndex);
    const fractionPart = decimalIndex === -1 ? '' : number.slice(decimalIndex + 1);
    const integerGroups = integerPart.split(/[.,]/);
    const validInteger = integerGroups.every(group => /^\d+$/.test(group))
        && (integerGroups.length === 1 || (
            integerGroups[0].length >= 1
            && integerGroups[0].length <= 3
            && integerGroups.slice(1).every(group => group.length === 3)
        ));

    if (!validInteger || (decimalIndex !== -1 && !/^\d+$/.test(fractionPart))) return null;

    const parsed = Number(`${integerPart.replace(/[.,]/g, '')}${fractionPart ? `.${fractionPart}` : ''}`);
    return Number.isFinite(parsed) ? sign * parsed : null;
}

function parseCoordinates(input) {
    const parts = input.trim().split(/,\s+/);
    if (parts.length !== 3) return null;

    const coordinates = parts.map(parseCoordinateNumber);
    if (coordinates.some(coordinate => coordinate === null)) return null;

    return { x: coordinates[0], y: coordinates[1], z: coordinates[2] };
}

function markLocation(image, x, y) {
    const pixelX = Math.round(x * (image.width - 1));
    const pixelY = Math.round((1 - y) * (image.height - 1));
    const outerRadius = 9;
    const innerRadius = 6;

    for (let offsetY = -outerRadius; offsetY <= outerRadius; offsetY++) {
        for (let offsetX = -outerRadius; offsetX <= outerRadius; offsetX++) {
            const distance = offsetX * offsetX + offsetY * offsetY;
            if (distance > outerRadius * outerRadius) continue;

            const targetX = pixelX + offsetX;
            const targetY = pixelY + offsetY;
            if (targetX < 0 || targetX >= image.width || targetY < 0 || targetY >= image.height) continue;

            const index = (image.width * targetY + targetX) * 4;
            const isCenter = distance <= innerRadius * innerRadius;
            image.data[index] = 255;
            image.data[index + 1] = isCenter ? 35 : 255;
            image.data[index + 2] = isCenter ? 35 : 255;
            image.data[index + 3] = 255;
        }
    }
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('coords')
        .setDescription('Show a location on the world map.')
        .addStringOption(option => option
            .setName('coordnates')
            .setDescription('Paste coordinates from ingame.')
            .setRequired(true)
        )
        .setContexts(
            InteractionContextType.BotDM,
            InteractionContextType.PrivateChannel,
            InteractionContextType.Guild
        ),

    async execute(interaction) {
        const input = interaction.options.getString('coordnates', true);
        const coordinates = parseCoordinates(input);
        if (!coordinates) {
            const embed = new EmbedBuilder()
                .setColor(0xff0000)
                .setTitle('Invalid coordinates')
                .setDescription('Could not parse those coordinates. Paste three coordinates, for example: `-332,058.608, 343,701.275, 43,038.246`.');
            return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
        }

        if (
            coordinates.x < MAP_BOUNDS.minX || coordinates.x > MAP_BOUNDS.maxX
            || coordinates.y < MAP_BOUNDS.minY || coordinates.y > MAP_BOUNDS.maxY
        ) {
            const embed = new EmbedBuilder()
                .setColor(0xff0000)
                .setTitle('Coordinates outside the map')
                .setDescription('The X or Y coordinate is outside the world map bounds.');
            return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
        }

        const mapPath = path.join(__dirname, '..', '..', 'assets', 'world-map.png');
        const image = PNG.sync.read(fs.readFileSync(mapPath));
        const mapX = (coordinates.x - MAP_BOUNDS.minX) / (MAP_BOUNDS.maxX - MAP_BOUNDS.minX);
        const mapY = (coordinates.y - MAP_BOUNDS.minY) / (MAP_BOUNDS.maxY - MAP_BOUNDS.minY);
        markLocation(image, mapX, mapY);

        const attachment = new AttachmentBuilder(PNG.sync.write(image), { name: 'world-map.png' });
        const embed = new EmbedBuilder()
            .setColor(0x3498db)
            .setTitle('World map location')
            .setDescription(`X: ${coordinates.x} | Y: ${coordinates.y} | Z: ${coordinates.z}`)
            .setImage('attachment://world-map.png');

        return interaction.reply({ embeds: [embed], files: [attachment] });
    }
};

module.exports.parseCoordinates = parseCoordinates;