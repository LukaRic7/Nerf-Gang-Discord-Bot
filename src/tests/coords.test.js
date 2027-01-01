const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const command = require('../user_commands/coords');
const { parseCoordinates } = command;

async function decodeImage(buffer) {
    const image = await loadImage(buffer);
    const canvas = createCanvas(image.width, image.height);
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    return {
        width: image.width,
        height: image.height,
        data: context.getImageData(0, 0, image.width, image.height).data
    };
}

function findMarkerCenters(image) {
    const redPixels = new Set();
    for (let y = 0; y < image.height; y++) {
        for (let x = 0; x < image.width; x++) {
            const index = (y * image.width + x) * 4;
            if (image.data[index] > 180 && image.data[index + 1] < 100 && image.data[index + 2] < 100) {
                redPixels.add(y * image.width + x);
            }
        }
    }

    const visited = new Set();
    const centers = [];
    for (const pixel of redPixels) {
        if (visited.has(pixel)) continue;

        const pending = [pixel];
        const component = [];
        visited.add(pixel);
        while (pending.length) {
            const current = pending.pop();
            component.push(current);
            const x = current % image.width;
            const y = Math.floor(current / image.width);
            for (let offsetY = -1; offsetY <= 1; offsetY++) {
                for (let offsetX = -1; offsetX <= 1; offsetX++) {
                    const neighborX = x + offsetX;
                    const neighborY = y + offsetY;
                    const neighbor = neighborY * image.width + neighborX;
                    if (
                        neighborX >= 0 && neighborX < image.width
                        && neighborY >= 0 && neighborY < image.height
                        && redPixels.has(neighbor) && !visited.has(neighbor)
                    ) {
                        visited.add(neighbor);
                        pending.push(neighbor);
                    }
                }
            }
        }

        if (component.length < 20) continue;
        centers.push({
            x: component.reduce((sum, pixel) => sum + pixel % image.width, 0) / component.length,
            y: component.reduce((sum, pixel) => sum + Math.floor(pixel / image.width), 0) / component.length
        });
    }
    return centers;
}

test('parses coordinates with either thousands and decimal separators', () => {
    assert.deepEqual(
        parseCoordinates('-332,058.608, 343,701.275, 43,038.246'),
        { z: -332058.608, x: 343701.275, y: 43038.246 }
    );
    assert.deepEqual(
        parseCoordinates('-332.098,778, 343.785,83, 43.018,791'),
        { z: -332098.778, x: 343785.83, y: 43018.791 }
    );
    assert.deepEqual(
        parseCoordinates('-64,445.642, 437,541.333, 22,905.929'),
        { z: -64445.642, x: 437541.333, y: 22905.929 }
    );
});

test('rejects malformed coordinates', () => {
    assert.equal(parseCoordinates('not coordinates'), null);
    assert.equal(parseCoordinates('1, 2'), null);
    assert.equal(parseCoordinates('1,234.5, 6x, 7'), null);
});

test('attached map zooms and centers the requested location with an add-location action', async () => {
    let response;
    const message = { id: 'map-message' };
    await command.execute({
        id: 'initial-player-interaction',
        options: { getString: () => '43, 50,000, -47,500' },
        user: { id: 'player-1', username: 'PlayerOne' },
        member: { displayName: 'Player One' },
        deferReply: async () => {},
        editReply: async payload => { response = payload; return message; }
    });

    assert.equal(response.embeds[0].data.image.url, 'attachment://world-map.jpg');
    assert.equal(response.files[0].name, 'world-map.jpg');
    assert.ok(response.files[0].attachment.length < 8 * 1024 * 1024);
    assert.equal(response.components[0].components[0].data.custom_id, 'coords:add');

    const image = await decodeImage(response.files[0].attachment);
    assert.equal(image.width, 4096);
    assert.equal(image.width, image.height);
    const pixelX = Math.floor(image.width / 2);
    const pixelY = Math.floor(image.height / 2);
    const index = (image.width * pixelY + pixelX) * 4;

    assert.ok(image.data[index] > 180 && image.data[index + 1] < 100 && image.data[index + 2] < 100);
});

test('map button opens a coordinate modal and updates the same image for another player', async () => {
    let updatedMessage;
    const message = {
        id: 'shared-map',
        edit: async payload => { updatedMessage = payload; }
    };
    await command.execute({
        id: 'initial-map-interaction',
        options: { getString: () => '-332.336,555, 343.576,45, 43.009,698' },
        user: { id: 'player-1', username: 'PlayerOne' },
        member: { displayName: 'Player One' },
        deferReply: async () => {},
        editReply: async () => message
    });

    let modal;
    await command.handleInteraction({
        isButton: () => true,
        customId: 'coords:add',
        message,
        showModal: async value => { modal = value; }
    });

    assert.equal(modal.data.custom_id, 'coords:submit:shared-map');
    assert.equal(modal.toJSON().components[0].component.custom_id, 'coordinates');

    let deferredUpdate = false;
    let followUpCount = 0;
    await command.handleInteraction({
        isButton: () => false,
        isModalSubmit: () => true,
        customId: modal.data.custom_id,
        id: 'interaction-player-2',
        user: { id: 'player-2', username: 'PlayerTwo' },
        member: { displayName: 'Player Two' },
        fields: { getTextInputValue: () => '100,000, -100,000, 35' },
        message,
        deferUpdate: async () => { deferredUpdate = true; },
        followUp: async () => { followUpCount++; }
    });

    assert.equal(deferredUpdate, true);
    assert.equal(followUpCount, 0);
    assert.equal(
        updatedMessage.embeds[0].data.description,
        'Player One: `343576.45, -332336.555`\nPlayer Two: `-100000, 100000`'
    );
    assert.equal(updatedMessage.components[0].components[0].data.custom_id, 'coords:add');
    assert.equal(updatedMessage.attachments.length, 0);

    assert.equal(updatedMessage.files[0].name, 'world-map.jpg');
    assert.ok(updatedMessage.files[0].attachment.length < 8 * 1024 * 1024);
    const image = await decodeImage(updatedMessage.files[0].attachment);
    assert.equal(image.width, 2048);
    assert.equal(image.width, image.height);
    let redPixels = 0;
    for (let index = 0; index < image.data.length; index += 4) {
        if (image.data[index] > 180 && image.data[index + 1] < 100 && image.data[index + 2] < 100) {
            redPixels++;
        }
    }
    assert.ok(redPixels > 60);
    const markerCenters = findMarkerCenters(image);
    assert.equal(markerCenters.length, 2);
    const expectedDistanceRatio = (443576.45 / (602000 - -502000))
        / (432336.555 / (512000 - -607000));
    const actualDistanceRatio = Math.abs(markerCenters[0].x - markerCenters[1].x)
        / Math.abs(markerCenters[0].y - markerCenters[1].y);
    assert.ok(Math.abs(actualDistanceRatio - expectedDistanceRatio) < 0.1);
    const xSpan = 443576.45 / (602000 - -502000) * (1024 - 1);
    const ySpan = 432336.555 / (512000 - -607000) * (1024 - 1);
    const xMargin = 100000 / (602000 - -502000) * (1024 - 1);
    const yMargin = 100000 / (512000 - -607000) * (1024 - 1);
    const expectedCropSize = Math.max(xSpan + xMargin * 2, ySpan + yMargin * 2);
    const expectedPixelDistance = xSpan * image.width / expectedCropSize;
    assert.ok(Math.abs(Math.abs(markerCenters[0].x - markerCenters[1].x) - expectedPixelDistance) < 5);

    await command.expireMapSession(message.id);
    assert.deepEqual(updatedMessage.components, []);

    let expiredResponse;
    await command.handleInteraction({
        isButton: () => true,
        customId: 'coords:add',
        message,
        reply: async response => { expiredResponse = response; }
    });
    assert.match(expiredResponse.content, /session has expired/);
});

test('all supported map resolutions exist', () => {
    for (const resolution of [1024, 2048, 4096]) {
        const mapPath = path.join(__dirname, '..', 'assets', `world-map-${resolution}.png`);
        assert.equal(fs.existsSync(mapPath), true);
    }
});

test('writes a manual coordinate-line preview image', async () => {
    const locations = [
        { displayName: 'Player One', coordinates: { z: 50000, x: 50000, y: 30000 } },
        { displayName: 'Player Two', coordinates: { z: 55000, x: 52000, y: 30000 } },
        { displayName: 'Player Three', coordinates: { z: 350000, x: 50000, y: 30000 } },
        { displayName: 'Player Four', coordinates: { z: -80000, x: 250000, y: 30000 } }
    ];

    const clusters = command.createCoordinateClusters(locations);
    assert.equal(clusters.length, 3);
    assert.equal(clusters[0].locationIndexes.length, 2);

    const image = await command.renderMap(locations);
    const previewPath = path.join(__dirname, '..', '..', 'coords-lines-preview.jpg');
    fs.writeFileSync(previewPath, image);
    assert.equal(fs.existsSync(previewPath), true);
    assert.ok(fs.statSync(previewPath).size > 100000);
});
