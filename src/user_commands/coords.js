const {
    AttachmentBuilder,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    InteractionContextType,
    LabelBuilder,
    ModalBuilder,
    MessageFlags,
    SlashCommandBuilder,
    TextInputBuilder,
    TextInputStyle
} = require('discord.js');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const fs = require('node:fs');
const path = require('node:path');

const MAP_BOUNDS = {
    minZ: -607000,
    maxZ: 512000,
    minX: -502000,
    maxX: 602000
};

const MIN_MAP_MARGIN_UNITS = 100000;
const BUTTON_LIFETIME_MS = 10 * 60 * 1000;
const ALLOW_MULTIPLE_LOCATIONS_PER_USER = false;
const BASE_MAP_SIZE = 1024;
const DOT_OUTER_RADIUS = 10;
const DOT_INNER_RADIUS = 8;
const PLAYER_NAME_FONT_SIZE = 20;
const DISTANCE_TAG_FONT_SIZE = 22;
const MAP_RESOLUTION_2048_THRESHOLD = 768;
const MAP_RESOLUTION_4096_THRESHOLD = 512;
const MAP_IMAGE_NAME = 'world-map.jpg';
const MAP_PATHS = {
    1024: path.join(__dirname, '..', 'assets', 'world-map-1024.png'),
    2048: path.join(__dirname, '..', 'assets', 'world-map-2048.png'),
    4096: path.join(__dirname, '..', 'assets', 'world-map-4096.png')
};
const COMPONENT_PREFIX = 'coords:';
const mapSessions = new Map();
const messageUpdateQueues = new Map();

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

    return { z: coordinates[0], x: coordinates[1], y: coordinates[2] };
}

function isWithinMap(coordinates) {
    return coordinates.x >= MAP_BOUNDS.minX && coordinates.x <= MAP_BOUNDS.maxX
        && coordinates.z >= MAP_BOUNDS.minZ && coordinates.z <= MAP_BOUNDS.maxZ;
}

function getMapPoint(image, coordinates) {
    return {
        x: (coordinates.x - MAP_BOUNDS.minX) / (MAP_BOUNDS.maxX - MAP_BOUNDS.minX) * (image.width - 1),
        y: (coordinates.z - MAP_BOUNDS.minZ) / (MAP_BOUNDS.maxZ - MAP_BOUNDS.minZ) * (image.height - 1)
    };
}

function getMapCrop(points, imageWidth, imageHeight) {
    const minX = Math.min(...points.map(point => point.x));
    const maxX = Math.max(...points.map(point => point.x));
    const minY = Math.min(...points.map(point => point.y));
    const maxY = Math.max(...points.map(point => point.y));
    const marginX = MIN_MAP_MARGIN_UNITS
        / (MAP_BOUNDS.maxX - MAP_BOUNDS.minX)
        * (imageWidth - 1);
    const marginY = MIN_MAP_MARGIN_UNITS
        / (MAP_BOUNDS.maxZ - MAP_BOUNDS.minZ)
        * (imageHeight - 1);
    const size = Math.min(
        imageWidth,
        imageHeight,
        Math.max(maxX - minX + marginX * 2, maxY - minY + marginY * 2)
    );
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    const x = Math.max(0, Math.min(imageWidth - size, centerX - size / 2));
    const y = Math.max(0, Math.min(imageHeight - size, centerY - size / 2));

    return { x, y, size };
}

function drawMarker(context, x, y, scale) {
    context.beginPath();
    context.arc(x, y, DOT_OUTER_RADIUS * scale, 0, Math.PI * 2);
    context.fillStyle = '#ffffff';
    context.fill();
    context.beginPath();
    context.arc(x, y, DOT_INNER_RADIUS * scale, 0, Math.PI * 2);
    context.fillStyle = '#ff2323';
    context.fill();
}

function createCoordinateClusters(locations) {
    const parents = locations.map((_, index) => index);
    const find = index => {
        while (parents[index] !== index) {
            parents[index] = parents[parents[index]];
            index = parents[index];
        }
        return index;
    };
    const union = (left, right) => {
        const leftRoot = find(left);
        const rightRoot = find(right);
        if (leftRoot !== rightRoot) parents[rightRoot] = leftRoot;
    };

    for (let left = 0; left < locations.length; left++) {
        for (let right = left + 1; right < locations.length; right++) {
            const leftCoordinates = locations[left].coordinates;
            const rightCoordinates = locations[right].coordinates;
            const distanceUnits = Math.hypot(
                rightCoordinates.x - leftCoordinates.x,
                rightCoordinates.z - leftCoordinates.z
            );
            if (distanceUnits < 10000) union(left, right);
        }
    }

    const groupedIndexes = new Map();
    for (let index = 0; index < locations.length; index++) {
        const root = find(index);
        if (!groupedIndexes.has(root)) groupedIndexes.set(root, []);
        groupedIndexes.get(root).push(index);
    }

    return [...groupedIndexes.values()].map(locationIndexes => {
        const groupedLocations = locationIndexes.map(index => locations[index].coordinates);
        return {
            locationIndexes,
            representative: {
                x: groupedLocations.reduce((sum, coordinates) => sum + coordinates.x, 0) / groupedLocations.length,
                z: groupedLocations.reduce((sum, coordinates) => sum + coordinates.z, 0) / groupedLocations.length
            }
        };
    });
}

function getDistanceKilometers(left, right) {
    const distanceUnits = Math.hypot(
        right.x - left.x,
        right.z - left.z
    );
    return distanceUnits / 100000;
}

function getReadableTextColor(context, x, y, width, height) {
    const sampleX = Math.max(0, Math.min(context.canvas.width - 1, Math.floor(x)));
    const sampleY = Math.max(0, Math.min(context.canvas.height - 1, Math.floor(y)));
    const sampleWidth = Math.max(1, Math.min(context.canvas.width - sampleX, Math.floor(width)));
    const sampleHeight = Math.max(1, Math.min(context.canvas.height - sampleY, Math.floor(height)));
    const pixels = context.getImageData(sampleX, sampleY, sampleWidth, sampleHeight).data;
    let luminance = 0;
    let count = 0;

    for (let index = 0; index < pixels.length; index += 4) {
        luminance += (0.2126 * pixels[index] + 0.7152 * pixels[index + 1] + 0.0722 * pixels[index + 2]);
        count++;
    }

    return count && luminance / count > 145 ? '#101010' : '#ffffff';
}

function drawDistanceLines(context, clusters, points, crop, outputSize, resolutionScale) {
    const basePoints = clusters.map(cluster => {
        const clusterPoints = cluster.locationIndexes.map(index => points[index]);
        const point = {
            x: clusterPoints.reduce((sum, clusterPoint) => sum + clusterPoint.x, 0) / clusterPoints.length,
            y: clusterPoints.reduce((sum, clusterPoint) => sum + clusterPoint.y, 0) / clusterPoints.length
        };
        return {
            x: (point.x - crop.x) * outputSize / crop.size,
            y: (point.y - crop.y) * outputSize / crop.size,
            representative: cluster.representative
        };
    });

    for (let left = 0; left < basePoints.length; left++) {
        for (let right = left + 1; right < basePoints.length; right++) {
            const start = basePoints[left];
            const end = basePoints[right];
            let deltaX = end.x - start.x;
            let deltaY = end.y - start.y;
            const length = Math.hypot(deltaX, deltaY);
            if (length < 1) continue;

            const unitX = deltaX / length;
            const unitY = deltaY / length;
            const margin = (DOT_OUTER_RADIUS + 3) * resolutionScale;
            const startX = start.x + unitX * margin;
            const startY = start.y + unitY * margin;
            const endX = end.x - unitX * margin;
            const endY = end.y - unitY * margin;

            context.save();
            context.beginPath();
            context.moveTo(startX, startY);
            context.lineTo(endX, endY);
            context.strokeStyle = 'rgba(20, 20, 20, 0.58)';
            context.lineWidth = 3 * resolutionScale;
            context.setLineDash([10 * resolutionScale, 7 * resolutionScale]);
            context.stroke();
            context.restore();

            const distanceText = `${getDistanceKilometers(
                start.representative,
                end.representative
            ).toFixed(1)} km`;
            context.save();
            context.font = `700 ${DISTANCE_TAG_FONT_SIZE * resolutionScale}px sans-serif`;
            context.textAlign = 'center';
            context.textBaseline = 'middle';
            const textWidth = context.measureText(distanceText).width;
            const paddingX = 5 * resolutionScale;
            const paddingY = 3 * resolutionScale;
            const boxWidth = textWidth + paddingX * 2;
            const boxHeight = 24 * resolutionScale;
            const midpointX = (startX + endX) / 2;
            const midpointY = (startY + endY) / 2;
            let normalX = -unitY;
            let normalY = unitX;
            const labelOffset = 14 * resolutionScale;
            const boxCenterX = midpointX + normalX * labelOffset;
            const boxCenterY = midpointY + normalY * labelOffset;

            let angle = Math.atan2(deltaY, deltaX);
            if (angle > Math.PI / 2) angle -= Math.PI;
            if (angle < -Math.PI / 2) angle += Math.PI;
            context.translate(boxCenterX, boxCenterY);
            context.rotate(angle);
            context.fillStyle = 'rgba(20, 20, 20, 0.78)';
            context.fillRect(-boxWidth / 2, -boxHeight / 2, boxWidth, boxHeight);
            context.fillStyle = getReadableTextColor(
                context,
                boxCenterX - boxWidth / 2,
                boxCenterY - boxHeight / 2,
                boxWidth,
                boxHeight
            );
            context.fillText(distanceText, 0, 0);
            context.restore();
        }
    }
}

async function renderMap(locations) {
    const baseMap = await loadImage(fs.readFileSync(MAP_PATHS[BASE_MAP_SIZE]));
    const points = locations.map(location => ({
        location,
        ...getMapPoint(baseMap, location.coordinates)
    }));
    const crop = getMapCrop(points, baseMap.width, baseMap.height);
    const resolution = crop.size <= MAP_RESOLUTION_4096_THRESHOLD
        ? 4096
        : crop.size <= MAP_RESOLUTION_2048_THRESHOLD
            ? 2048
            : BASE_MAP_SIZE;
    const map = resolution === BASE_MAP_SIZE
        ? baseMap
        : await loadImage(fs.readFileSync(MAP_PATHS[resolution]));
    const outputSize = map.width;
    const resolutionScale = outputSize / BASE_MAP_SIZE;
    const canvas = createCanvas(outputSize, outputSize);
    const context = canvas.getContext('2d');

    context.drawImage(
        map,
        crop.x * resolutionScale,
        crop.y * resolutionScale,
        crop.size * resolutionScale,
        crop.size * resolutionScale,
        0, 0, canvas.width, canvas.height
    );

    const clusters = createCoordinateClusters(locations);
    if (clusters.length > 1) {
        drawDistanceLines(context, clusters, points, crop, canvas.width, resolutionScale);
    }

    for (const point of points) {
        const x = (point.x - crop.x) * canvas.width / crop.size;
        const y = (point.y - crop.y) * canvas.height / crop.size;
        drawMarker(context, x, y, resolutionScale);

        context.font = `${PLAYER_NAME_FONT_SIZE * resolutionScale}px sans-serif`;
        context.textBaseline = 'top';
        const label = point.location.displayName;
        const paddingX = 8 * resolutionScale;
        const paddingY = 6 * resolutionScale;
        const labelWidth = context.measureText(label).width;
        const boxWidth = labelWidth + paddingX * 2;
        const boxHeight = 28 * resolutionScale;
        const boxX = Math.max(
            2 * resolutionScale,
            Math.min(canvas.width - boxWidth - 2 * resolutionScale, x - boxWidth / 2)
        );
        const boxY = Math.max(2 * resolutionScale, y - boxHeight - 4 * resolutionScale);

        context.fillStyle = 'rgba(0, 0, 0, 0.65)';
        context.fillRect(boxX, boxY, boxWidth, boxHeight);
        context.fillStyle = '#ffffff';
        context.fillText(label, boxX + paddingX, boxY + paddingY);
    }

    return canvas.toBuffer('image/jpeg', 90);
}

function createMapEmbed(locations) {
    const description = locations
        .slice(0, 30)
        .map(({ displayName, coordinates }) => `${displayName}: \`${coordinates.x}, ${coordinates.z}\``)
        .join('\n');
    const remainingCount = locations.length - Math.min(locations.length, 30);

    return new EmbedBuilder()
        .setColor(0x3498db)
        .setTitle('World Map Locations')
        .setDescription(`${description}${remainingCount ? `\n…and ${remainingCount} more.` : ''}`)
        .setImage(`attachment://${MAP_IMAGE_NAME}`);
}

function createComponents() {
    const button = new ButtonBuilder({
        custom_id: `${COMPONENT_PREFIX}add`,
        label: 'Add Your Coordinates',
        style: ButtonStyle.Primary
    });
    return [new ActionRowBuilder({ components: [button.toJSON()] })];
}

function getDisplayName(interaction) {
    return interaction.member?.displayName
        || interaction.member?.nick
        || interaction.user.globalName
        || interaction.user.username;
}

function isValidLocationInput(input) {
    const coordinates = parseCoordinates(input);
    return coordinates && isWithinMap(coordinates) ? coordinates : null;
}

async function expireMapSession(messageId) {
    const session = mapSessions.get(messageId);
    if (!session) return;

    session.active = false;
    mapSessions.delete(messageId);
    const removeButton = () => session.message.edit({ components: [] });
    const previousUpdate = messageUpdateQueues.get(messageId) || Promise.resolve();
    const expiryUpdate = previousUpdate.then(removeButton, removeButton);
    messageUpdateQueues.set(messageId, expiryUpdate);

    try {
        await expiryUpdate;
    } finally {
        if (messageUpdateQueues.get(messageId) === expiryUpdate) messageUpdateQueues.delete(messageId);
    }
}

async function handleInteraction(interaction) {
    if (interaction.isButton() && interaction.customId === `${COMPONENT_PREFIX}add`) {
        if (!mapSessions.get(interaction.message.id)?.active) {
            return interaction.reply({
                content: 'This map session has expired. Run `/coords` again to create a new map.',
                flags: MessageFlags.Ephemeral
            });
        }

        const modal = new ModalBuilder()
            .setCustomId(`${COMPONENT_PREFIX}submit:${interaction.message.id}`)
            .setTitle('Add your map location')
            .addLabelComponents(new LabelBuilder({
                label: 'Paste your in-game coordinates',
                component: new TextInputBuilder({
                    custom_id: 'coordinates',
                    placeholder: '123,123.123, -456,456.456, 789,789.789',
                    style: TextInputStyle.Short,
                    required: true
                }).toJSON()
            }));
        return interaction.showModal(modal);
    }

    if (!interaction.isModalSubmit() || !interaction.customId.startsWith(`${COMPONENT_PREFIX}submit:`)) return;

    const messageId = interaction.customId.slice(`${COMPONENT_PREFIX}submit:`.length);
    const session = mapSessions.get(messageId);
    if (!session?.active) {
        return interaction.reply({
            content: 'This map session is no longer available. Run `/coords` again to create a new map.',
            flags: MessageFlags.Ephemeral
        });
    }

    const coordinates = isValidLocationInput(interaction.fields.getTextInputValue('coordinates'));
    if (!coordinates) {
        return interaction.reply({
            content: 'Those coordinates are invalid or outside the world map. Please paste three valid in-game coordinates.',
            flags: MessageFlags.Ephemeral
        });
    }

    await interaction.deferUpdate();
    const updateMap = async () => {
        if (!session.active) return false;

        const locationKey = ALLOW_MULTIPLE_LOCATIONS_PER_USER ? interaction.id : interaction.user.id;
        session.locations.set(locationKey, {
            displayName: getDisplayName(interaction),
            coordinates
        });
        const locations = [...session.locations.values()];
        const image = await renderMap(locations);
        if (!session.active) return false;

        await session.message.edit({
            embeds: [createMapEmbed(locations)],
            files: [new AttachmentBuilder(image, { name: MAP_IMAGE_NAME })],
            attachments: [],
            components: createComponents()
        });
        return true;
    };
    const previousUpdate = messageUpdateQueues.get(messageId) || Promise.resolve();
    const currentUpdate = previousUpdate.then(updateMap, updateMap);
    messageUpdateQueues.set(messageId, currentUpdate);

    try {
        const updated = await currentUpdate;
        if (!updated) {
            return interaction.followUp({
                content: 'This map session has expired. Run `/coords` again to create a new map.',
                flags: MessageFlags.Ephemeral
            });
        }
    } finally {
        if (messageUpdateQueues.get(messageId) === currentUpdate) messageUpdateQueues.delete(messageId);
    }
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('coords')
        .setDescription('Show your location on the world map. Other people can add their location later on.')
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
                .setDescription('Could not parse those coordinates. Paste Z, X, Y coordinates, for example: `123,123.123, -456,456.456, 789,789.789`.');
            return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
        }

        if (!isWithinMap(coordinates)) {
            const embed = new EmbedBuilder()
                .setColor(0xff0000)
                .setTitle('Coordinates outside the map')
                .setDescription('The X or Z coordinate is outside the world map bounds.');
            return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
        }

        await interaction.deferReply();
        const locationKey = ALLOW_MULTIPLE_LOCATIONS_PER_USER ? interaction.id : interaction.user.id;
        const locations = new Map([[locationKey, {
            displayName: getDisplayName(interaction),
            coordinates
        }]]);
        const image = await renderMap([...locations.values()]);
        const message = await interaction.editReply({
            embeds: [createMapEmbed([...locations.values()])],
            files: [new AttachmentBuilder(image, { name: MAP_IMAGE_NAME })],
            components: createComponents()
        });
        const session = { locations, message, active: true };
        mapSessions.set(message.id, session);
        const expiryTimer = setTimeout(() => {
            expireMapSession(message.id).catch(error => {
                console.error(`[Commands] Failed to expire /coords map ${message.id}:`, error);
            });
        }, BUTTON_LIFETIME_MS);
        expiryTimer.unref();
        return message;
    },

    handleInteraction
};

module.exports.parseCoordinates = parseCoordinates;
module.exports.expireMapSession = expireMapSession;
module.exports.renderMap = renderMap;
module.exports.createCoordinateClusters = createCoordinateClusters;