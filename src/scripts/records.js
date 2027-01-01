const { randomUUID } = require('node:crypto');
const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    MessageFlags,
    ModalBuilder,
    PermissionFlagsBits,
    StringSelectMenuBuilder,
    TextInputBuilder,
    TextInputStyle
} = require('discord.js');
const {
    readStoredMessageIds,
    storeMessageIds
} = require('../utils/message_ids');

const COMPONENT_PREFIX = 'records:';
const RECORDS_EMBED_COLOR = 0x5865F2;
const PLAYER_PAGE_SIZE = 10;
const NOTE_PAGE_SIZE = 8;
const SESSION_TTL_MS = 15 * 60 * 1000;
const pendingSessions = new Map();

function getRequiredEnvironmentVariable(name) {
    const value = process.env[name]?.trim();
    if (!value) throw new Error(`Missing ${name} environment variable`);
    return value;
}

function formatNumber(value) {
    return Number(value || 0).toLocaleString('en-US');
}

function escapeMarkdown(value) {
    return String(value || '').replace(/([*_~`|])/g, '\\$1');
}

function escapeCodeBlock(value) {
    return String(value || '').replace(/```/g, '``\u200b`');
}

function truncate(value, maxLength) {
    const text = String(value || '');
    return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function formatDateTime(value) {
    if (typeof value !== 'string') return 'Unknown time';
    const dateInput = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
        ? `${value.replace(' ', 'T')}Z`
        : value;
    const date = new Date(dateInput);
    if (Number.isNaN(date.getTime())) return value;
    const pad = number => String(number).padStart(2, '0');
    return `${date.getUTCFullYear()}/${pad(date.getUTCMonth() + 1)}/${pad(date.getUTCDate())} `
        + `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
}

function formatProfileDateTime(value) {
    if (typeof value !== 'string') return 'Unknown time';
    const dateInput = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
        ? `${value.replace(' ', 'T')}Z`
        : value;
    const date = new Date(dateInput);
    if (Number.isNaN(date.getTime())) return value;
    const pad = number => String(number).padStart(2, '0');
    return `${pad(date.getUTCMonth() + 1)}/${pad(date.getUTCDate())}/${date.getUTCFullYear()} `
        + `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

function formatDuration(minutes) {
    const totalMinutes = Math.max(0, Math.round(Number(minutes) || 0));
    const hours = Math.floor(totalMinutes / 60);
    const remainingMinutes = totalMinutes % 60;
    if (hours > 0) return `${formatNumber(hours)}h ${remainingMinutes}m`;
    return `${remainingMinutes}m`;
}

function createMainEmbed(summary) {
    const lastAuthor = summary.lastNoteAuthor?.discord_displayname
        || summary.lastNoteAuthor?.discord_username;
    const description = [
        '- Write a note about a player you met on The Isle - good or bad.',
        '- Lookup players, their stats and all their notes people have written about them.',
        '',
        '⚠️ **All notes are public, vile language is not filtered.**',
        '',
        lastAuthor
            ? `*Last note was entered by:* **${escapeMarkdown(lastAuthor)}**`
            : '*No notes have been entered yet.*'
    ].join('\n');

    return new EmbedBuilder()
        .setTitle('🗃️ Records - Diginal Notebook')
        .setDescription(description)
        .setTimestamp(new Date())
        .addFields(
            {
                name: '📝 Notes Written',
                value: `\`\`\`diff\n+ Positive: ${formatNumber(summary.positive_note_count)}\n- Negative: ${formatNumber(summary.negative_note_count)}\n\`\`\``,
                inline: true
            },
            {
                name: '👤 Players Identified',
                value: `\`\`\`yaml\n${formatNumber(summary.player_count)} players\n \n\`\`\``,
                inline: true
            }
        );
}

function createMainComponents() {
    return [new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`${COMPONENT_PREFIX}lookup`)
            .setLabel('Lookup a Player')
            .setEmoji('🔍')
            .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
            .setCustomId(`${COMPONENT_PREFIX}write`)
            .setLabel('Write a Note')
            .setEmoji('✏️')
            .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
            .setCustomId(`${COMPONENT_PREFIX}delete`)
            .setLabel('Delete a Note')
            .setEmoji('🗑️')
            .setStyle(ButtonStyle.Danger)
    )];
}

async function publishRecordsEmbedWithClient(client, database) {
    const guildId = getRequiredEnvironmentVariable('GUILD_ID');
    const channelId = getRequiredEnvironmentVariable('RECORDS_CHANNEL_ID');
    const guild = await client.guilds.fetch(guildId);
    const channel = await guild.channels.fetch(channelId);
    if (!channel?.isTextBased()) throw new Error(`Channel ${channelId} is not text-based`);

    const payload = {
        embeds: [createMainEmbed(await database.getRecordsSummary())],
        components: createMainComponents()
    };
    const messageId = readStoredMessageIds().records_message_id;
    if (messageId) {
        let message;
        try {
            message = await channel.messages.fetch(messageId);
        } catch (error) {
            if (error.code !== 10008) throw error;
        }
        if (message) {
            try {
                await message.edit(payload);
                return messageId;
            } catch (error) {
                if (error.code !== 10008) throw error;
            }
        }
    }

    const message = await channel.send(payload);
    storeMessageIds({ records_message_id: message.id });
    return message.id;
}

function createSearchModal(action) {
    const title = {
        lookup: 'Lookup a Player',
        write: 'Write a Note',
        delete: 'Delete a Note'
    }[action];
    const modal = new ModalBuilder()
        .setCustomId(`${COMPONENT_PREFIX}modal:${action}`)
        .setTitle(title);
    const inputs = [
        ['steam_name', 'Steam name', 100],
        ['steam_id', 'Steam ID', 64],
        ['discord_name', 'Discord name', 100],
        ['discord_id', 'Discord ID', 32]
    ].map(([id, label, maxLength]) => new TextInputBuilder()
        .setCustomId(id)
        .setLabel(label)
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setMaxLength(maxLength));

    if (action === 'write') {
        inputs.push(new TextInputBuilder()
            .setCustomId('note')
            .setLabel('Note (1–300 characters)')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true)
            .setMinLength(1)
            .setMaxLength(300));
    }
    modal.addComponents(...inputs.map(input => new ActionRowBuilder().addComponents(input)));
    return modal;
}

function createSession(userId, state) {
    const id = randomUUID();
    const timer = setTimeout(() => pendingSessions.delete(id), SESSION_TTL_MS);
    timer.unref?.();
    pendingSessions.set(id, { ...state, id, userId, timer });
    return id;
}

function removeSession(id) {
    const session = pendingSessions.get(id);
    if (session) clearTimeout(session.timer);
    pendingSessions.delete(id);
}

async function replyEphemeral(interaction, content) {
    const payload = { content, flags: MessageFlags.Ephemeral };
    if (interaction.deferred || interaction.replied) {
        return interaction.followUp(payload);
    }
    return interaction.reply(payload);
}

async function getSessionForInteraction(interaction, sessionId) {
    const session = pendingSessions.get(sessionId);
    if (!session) {
        await replyEphemeral(interaction, 'This records action expired. Please start again.');
        return null;
    }
    if (session.userId !== interaction.user.id) {
        await replyEphemeral(interaction, 'This records action belongs to another user.');
        return null;
    }
    return session;
}

function inlineId(value) {
    return `\`${String(value || 'Not linked').replace(/`/g, '\\`')}\``;
}

function playerName(player) {
    return player.steam_name || player.discord_name || `Player ${player.id}`;
}

function candidateDescription(player, index) {
    return [
        `**#${index + 1}**`,
        `Steam: ${escapeMarkdown(truncate(player.steam_name || 'Not linked', 60))} (${inlineId(player.steam_id)})`,
        `Discord: ${escapeMarkdown(truncate(player.discord_name || 'Not linked', 60))} (${inlineId(player.discord_id)})`,
        `Notes: ${formatNumber(player.note_count)}`
    ].join(' • ');
}

function createCandidateView(session) {
    const start = session.page * PLAYER_PAGE_SIZE;
    const pageCandidates = session.players.slice(start, start + PLAYER_PAGE_SIZE);
    const pages = Math.max(1, Math.ceil(session.players.length / PLAYER_PAGE_SIZE));
    const description = [
        'Choose the matching player below.',
        '`S` means Steam name/ID; `D` means Discord name/ID.',
        '',
        ...pageCandidates.map((player, index) => candidateDescription(player, start + index))
    ].join('\n');
    const embed = new EmbedBuilder()
        .setColor(RECORDS_EMBED_COLOR)
        .setTitle(`Multiple players found (${formatNumber(session.players.length)})`)
        .setDescription(description);

    const components = [];
    for (let index = 0; index < pageCandidates.length; index += 5) {
        const row = new ActionRowBuilder();
        for (const [offset, player] of pageCandidates.slice(index, index + 5).entries()) {
            const candidateIndex = start + index + offset;
            const label = truncate(
                `#${candidateIndex + 1} S: ${player.steam_name || '—'} / D: ${player.discord_name || '—'}`,
                80
            );
            row.addComponents(new ButtonBuilder()
                .setCustomId(`${COMPONENT_PREFIX}candidate:${session.id}:${candidateIndex}`)
                .setLabel(label)
                .setStyle(ButtonStyle.Secondary));
        }
        components.push(row);
    }
    if (pages > 1) {
        components.push(new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`${COMPONENT_PREFIX}candidate-page:${session.id}:previous`)
                .setLabel('Previous')
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(session.page === 0),
            new ButtonBuilder()
                .setCustomId(`${COMPONENT_PREFIX}candidate-page:${session.id}:next`)
                .setLabel('Next')
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(session.page >= pages - 1)
        ));
    }
    return { embeds: [embed], components };
}

function createPolarityView(userId, playerId, note) {
    const sessionId = createSession(userId, {
        kind: 'polarity',
        playerId,
        note
    });
    const embed = new EmbedBuilder()
        .setColor(RECORDS_EMBED_COLOR)
        .setTitle('Classify this note')
        .setDescription(`Choose whether this note describes a positive or negative experience.\n\n> ${escapeMarkdown(truncate(note, 800))}`);
    return {
        embeds: [embed],
        components: [new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`${COMPONENT_PREFIX}polarity:${sessionId}:positive`)
                .setLabel('Positive')
                .setStyle(ButtonStyle.Success),
            new ButtonBuilder()
                .setCustomId(`${COMPONENT_PREFIX}polarity:${sessionId}:negative`)
                .setLabel('Negative')
                .setStyle(ButtonStyle.Danger)
        )]
    };
}

function createLeaderboardSummary(leaderboards) {
    if (!leaderboards.length) return 'Not found in a current leaderboard snapshot.';
    const categoryOrder = ['Nesting', 'Kills', 'K/D', 'Playtime', 'Survival', 'Bones', 'Meat'];
    const periodOrder = ['All-time', 'Monthly', 'Weekly'];
    const categoryEmojis = {
        Nesting: '🪹',
        Kills: '🔪',
        'K/D': '⚔️',
        Playtime: '⏱️',
        Survival: '🦖',
        Bones: '🦴',
        Meat: '🥩'
    };
    return [...leaderboards].sort((left, right) => {
        const [leftCategory, leftPeriod] = left.label.split(' — ');
        const [rightCategory, rightPeriod] = right.label.split(' — ');
        const categoryDifference = categoryOrder.indexOf(leftCategory) - categoryOrder.indexOf(rightCategory);
        if (categoryDifference !== 0) return categoryDifference;
        return periodOrder.indexOf(leftPeriod) - periodOrder.indexOf(rightPeriod);
    }).map(standing => {
        const [category, period] = standing.label.split(' — ');
        let value;
        if (standing.format === 'ratio') {
            value = Number(standing.value || 0).toFixed(2);
        } else if (standing.format === 'duration') {
            value = formatDuration(standing.value);
        } else {
            value = formatNumber(standing.value);
        }
        const unit = standing.unit ? ` ${standing.unit}` : '';
        const detail = standing.detail == null
            ? ''
            : category === 'Survival'
                ? ` (${escapeMarkdown(standing.detail)})`
                : ` (${formatNumber(standing.detail)} babies)`;
        return `${categoryEmojis[category] || '🏆'} ${category}${period ? ` (${period})` : ''}: `
            + `**#${formatNumber(standing.rank)}** - ${value}${unit}${detail}`;
    }).join('\n');
}

function createPlayerEmbed(profile, page = 0) {
    const player = profile.player;
    const description = [
        `**Steam:** ${escapeMarkdown(player.steam_name || 'Not linked')} ${inlineId(player.steam_id)}`,
        `**Discord:** ${escapeMarkdown(player.discord_name || 'Not linked')} ${inlineId(player.discord_id)}`,
        '',
        '## 🏆 Leaderboard',
        createLeaderboardSummary(profile.leaderboards),
        '',
        '## 📄 Notes'
    ].join('\n');
    const fields = [];
    const start = page * NOTE_PAGE_SIZE;
    const pageNotes = profile.notes.slice(start, start + NOTE_PAGE_SIZE);

    if (profile.notes.length === 0) {
        fields.push({ name: 'Notes', value: 'No notes have been written about this player.' });
    } else {
        pageNotes.forEach((note, index) => {
            const message = escapeCodeBlock(note.message)
                .replace(/\r\n?/g, '\n')
                .split('\n')
                .map((line, lineIndex) => `${lineIndex === 0 ? (note.is_positive ? '+' : '-') : ' '} ${line}`)
                .join('\n');
            const author = note.author_displayname || note.author_username || 'Unknown user';
            fields.push({
                name: truncate(
                    `Note ${start + index + 1} - ${formatProfileDateTime(note.created_at)} - ${escapeMarkdown(author)}`,
                    256
                ),
                value: `\`\`\`diff\n${message}\n\`\`\``,
                inline: false
            });
        });
    }

    const embed = new EmbedBuilder()
        .setColor(RECORDS_EMBED_COLOR)
        .setTitle('👤 Player Profile')
        .setDescription(description)
        .addFields(fields);
    if (player.discord_avatar_url) embed.setThumbnail(player.discord_avatar_url);
    return embed;
}

function createPlayerNotFoundView(userId, criteria, note) {
    const sessionId = createSession(userId, {
        kind: 'create-player',
        criteria,
        note
    });
    const identity = [
        criteria.steamName.trim()
            ? `**Steam name:** ${escapeMarkdown(criteria.steamName.trim())}`
            : null,
        criteria.steamId.trim()
            ? `**Steam ID:** ${inlineId(criteria.steamId.trim())}`
            : null,
        criteria.discordName.trim()
            ? `**Discord name:** ${escapeMarkdown(criteria.discordName.trim())}`
            : null,
        criteria.discordId.trim()
            ? `**Discord ID:** ${inlineId(criteria.discordId.trim())}`
            : null
    ].filter(Boolean);
    const embed = new EmbedBuilder()
        .setColor(RECORDS_EMBED_COLOR)
        .setTitle('Player Not Found')
        .setDescription([
            'No player matches the information you provided.',
            'Would you like to create a player with these details and continue writing your note?',
            '',
            ...identity
        ].join('\n'));

    return {
        embeds: [embed],
        components: [new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`${COMPONENT_PREFIX}create-player:${sessionId}`)
                .setLabel('Yes, continue')
                .setStyle(ButtonStyle.Success),
            new ButtonBuilder()
                .setCustomId(`${COMPONENT_PREFIX}cancel-create-player:${sessionId}`)
                .setLabel('Cancel')
                .setStyle(ButtonStyle.Secondary)
        )]
    };
}

function createProfilePayload(profile, userId, page = 0, sessionId = null) {
    const pageCount = Math.max(1, Math.ceil(profile.notes.length / NOTE_PAGE_SIZE));
    const boundedPage = Math.min(Math.max(page, 0), pageCount - 1);
    const components = [];
    if (pageCount > 1) {
        const id = sessionId || createSession(userId, {
            kind: 'profile',
            playerId: profile.player.id,
            page: boundedPage
        });
        const session = pendingSessions.get(id);
        if (session) session.page = boundedPage;
        components.push(new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`${COMPONENT_PREFIX}profile-page:${id}:previous`)
                .setLabel('Previous notes')
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(boundedPage === 0),
            new ButtonBuilder()
                .setCustomId(`${COMPONENT_PREFIX}profile-page:${id}:next`)
                .setLabel('Next notes')
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(boundedPage >= pageCount - 1)
        ));
    } else if (sessionId) {
        removeSession(sessionId);
    }
    return { embeds: [createPlayerEmbed(profile, boundedPage)], components };
}

function canModerate(interaction) {
    return Boolean(
        interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages)
        || interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
    );
}

function createDeletePayload(profile, userId, isModerator, page = 0, sessionId = null) {
    const pageCount = Math.max(1, Math.ceil(profile.notes.length / NOTE_PAGE_SIZE));
    const boundedPage = Math.min(Math.max(page, 0), pageCount - 1);
    const start = boundedPage * NOTE_PAGE_SIZE;
    const pageNotes = profile.notes.slice(start, start + NOTE_PAGE_SIZE);
    const deletableNotes = pageNotes.filter(note =>
        isModerator || note.author_discord_id === userId
    );
    const components = [];
    let id = sessionId;
    if (deletableNotes.length > 0 || pageCount > 1) {
        id = id || createSession(userId, {
            kind: 'delete',
            playerId: profile.player.id,
            page: boundedPage
        });
        const session = pendingSessions.get(id);
        if (session) session.page = boundedPage;
    }

    if (deletableNotes.length > 0) {
        const options = deletableNotes.map(note => {
            const noteIndex = profile.notes.findIndex(item => item.id === note.id) + 1;
            return {
                label: truncate(`${noteIndex} - ${formatDateTime(note.created_at)}`, 100),
                description: truncate(note.message.replace(/\s+/g, ' '), 100),
                value: String(note.id)
            };
        });
        components.push(new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId(`${COMPONENT_PREFIX}delete-note:${id}`)
                .setPlaceholder('Select a note to delete')
                .setMinValues(1)
                .setMaxValues(1)
                .addOptions(options)
        ));
    }

    if (pageCount > 1) {
        components.push(new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`${COMPONENT_PREFIX}delete-page:${id}:previous`)
                .setLabel('Previous notes')
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(boundedPage === 0),
            new ButtonBuilder()
                .setCustomId(`${COMPONENT_PREFIX}delete-page:${id}:next`)
                .setLabel('Next notes')
                .setStyle(ButtonStyle.Secondary)
                .setDisabled(boundedPage >= pageCount - 1)
        ));
    }

    const embed = createPlayerEmbed(profile, boundedPage)
        .setTitle(truncate(`Delete a Note — ${playerName(profile.player)}`, 256))
        .setFooter({
            text: profile.notes.length === 0
                ? 'There are no notes to delete.'
                : deletableNotes.length
                ? 'Select one of your notes, or any note if you have Manage Messages.'
                : 'You can delete only your own notes, unless you have Manage Messages.'
        });
    return { embeds: [embed], components };
}

async function renderActionForPlayer(interaction, database, action, playerId, note = null) {
    if (action === 'lookup') {
        const profile = await database.getPlayerProfile(playerId);
        if (!profile) {
            return interaction.editReply({
                content: 'That player record no longer exists.',
                embeds: [],
                components: []
            });
        }
        return interaction.editReply(createProfilePayload(profile, interaction.user.id));
    }
    if (action === 'write') {
        return interaction.editReply(createPolarityView(interaction.user.id, playerId, note));
    }

    const profile = await database.getPlayerProfile(playerId);
    if (!profile) {
        return interaction.editReply({
            content: 'That player record no longer exists.',
            embeds: [],
            components: []
        });
    }
    return interaction.editReply(createDeletePayload(
        profile,
        interaction.user.id,
        canModerate(interaction)
    ));
}

async function submitSearch(interaction, database, action) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const criteria = {
        steamName: interaction.fields.getTextInputValue('steam_name'),
        steamId: interaction.fields.getTextInputValue('steam_id'),
        discordName: interaction.fields.getTextInputValue('discord_name'),
        discordId: interaction.fields.getTextInputValue('discord_id')
    };
    const note = action === 'write'
        ? interaction.fields.getTextInputValue('note').trim()
        : null;
    if (!Object.values(criteria).some(value => value.trim())) {
        return interaction.editReply({
            content: 'Enter at least one Steam or Discord search field.',
            embeds: [],
            components: []
        });
    }
    if (action === 'write' && (!note || note.length > 300)) {
        return interaction.editReply({
            content: 'Notes must be between 1 and 300 characters.',
            embeds: [],
            components: []
        });
    }

    const players = await database.searchPlayers(criteria);
    if (players.length === 0) {
        if (action === 'write') {
            return interaction.editReply(
                createPlayerNotFoundView(interaction.user.id, criteria, note)
            );
        }
        return interaction.editReply({
            content: 'No matching players were found.',
            embeds: [],
            components: []
        });
    }
    if (players.length === 1) {
        return renderActionForPlayer(interaction, database, action, players[0].id, note);
    }

    const sessionId = createSession(interaction.user.id, {
        kind: 'candidates',
        action,
        note,
        players,
        page: 0
    });
    return interaction.editReply(createCandidateView(pendingSessions.get(sessionId)));
}

async function refreshMainEmbedAfterNoteChange(client, database) {
    try {
        await publishRecordsEmbedWithClient(client, database);
    } catch (error) {
        console.error('[Records] Failed to refresh the overview after a note change:', error);
    }
}

async function handleButton(interaction, database) {
    const parts = interaction.customId.split(':');
    const action = parts[1];
    if (['lookup', 'write', 'delete'].includes(action) && parts.length === 2) {
        await interaction.showModal(createSearchModal(action));
        return true;
    }

    if (action === 'create-player' || action === 'cancel-create-player') {
        const [, , sessionId] = parts;
        const session = await getSessionForInteraction(interaction, sessionId);
        if (!session || session.kind !== 'create-player') return true;
        await interaction.deferUpdate();
        if (action === 'cancel-create-player') {
            removeSession(sessionId);
            return interaction.editReply({
                content: 'Note cancelled. No player or note was created.',
                embeds: [],
                components: []
            });
        }

        try {
            const playerId = await database.createPlayerFromRecords(session.criteria);
            removeSession(sessionId);
            return interaction.editReply(
                createPolarityView(interaction.user.id, playerId, session.note)
            );
        } catch (error) {
            removeSession(sessionId);
            throw error;
        }
    }

    if (action === 'candidate-page') {
        const [, , sessionId, direction] = parts;
        const session = await getSessionForInteraction(interaction, sessionId);
        if (!session || session.kind !== 'candidates') return true;
        const pages = Math.ceil(session.players.length / PLAYER_PAGE_SIZE);
        session.page = Math.min(
            Math.max(session.page + (direction === 'next' ? 1 : -1), 0),
            pages - 1
        );
        await interaction.update(createCandidateView(session));
        return true;
    }

    if (action === 'candidate') {
        const [, , sessionId, indexText] = parts;
        const session = await getSessionForInteraction(interaction, sessionId);
        if (!session || session.kind !== 'candidates') return true;
        const index = Number(indexText);
        const pageStart = session.page * PLAYER_PAGE_SIZE;
        if (!Number.isInteger(index)
            || index < pageStart
            || index >= Math.min(pageStart + PLAYER_PAGE_SIZE, session.players.length)) {
            await replyEphemeral(interaction, 'That player selection is no longer available.');
            return true;
        }
        const selectedPlayer = session.players[index];
        removeSession(sessionId);
        await interaction.deferUpdate();
        await renderActionForPlayer(
            interaction,
            database,
            session.action,
            selectedPlayer.id,
            session.note
        );
        return true;
    }

    if (action === 'profile-page' || action === 'delete-page') {
        const [, , sessionId, direction] = parts;
        const session = await getSessionForInteraction(interaction, sessionId);
        const expectedKind = action === 'profile-page' ? 'profile' : 'delete';
        if (!session || session.kind !== expectedKind) return true;
        await interaction.deferUpdate();
        const profile = await database.getPlayerProfile(session.playerId);
        if (!profile) {
            removeSession(sessionId);
            return interaction.editReply({
                content: 'That player record no longer exists.',
                embeds: [],
                components: []
            });
        }
        const pageCount = Math.max(1, Math.ceil(profile.notes.length / NOTE_PAGE_SIZE));
        session.page = Math.min(
            Math.max(session.page + (direction === 'next' ? 1 : -1), 0),
            pageCount - 1
        );
        const payload = expectedKind === 'profile'
            ? createProfilePayload(profile, interaction.user.id, session.page, sessionId)
            : createDeletePayload(
                profile,
                interaction.user.id,
                canModerate(interaction),
                session.page,
                sessionId
            );
        return interaction.editReply(payload);
    }

    if (action === 'polarity') {
        const [, , sessionId, polarity] = parts;
        const session = await getSessionForInteraction(interaction, sessionId);
        if (!session || session.kind !== 'polarity'
            || (polarity !== 'positive' && polarity !== 'negative')) return true;
        await interaction.deferUpdate();
        await database.addNote({
            authorDiscordId: interaction.user.id,
            authorDisplayName: interaction.member?.displayName
                || interaction.member?.nick
                || interaction.user.username,
            authorUsername: interaction.user.username,
            playerId: session.playerId,
            message: session.note,
            isPositive: polarity === 'positive'
        });
        removeSession(sessionId);
        await refreshMainEmbedAfterNoteChange(interaction.client, database);
        const profile = await database.getPlayerProfile(session.playerId);
        if (!profile) {
            return interaction.editReply({
                content: 'The note was saved, but the player record could not be loaded.',
                embeds: [],
                components: []
            });
        }
        return interaction.editReply(createProfilePayload(profile, interaction.user.id));
    }

    return false;
}

async function handleSelectMenu(interaction, database) {
    if (!interaction.customId.startsWith(`${COMPONENT_PREFIX}delete-note:`)) return false;
    const sessionId = interaction.customId.slice(`${COMPONENT_PREFIX}delete-note:`.length);
    const session = await getSessionForInteraction(interaction, sessionId);
    if (!session || session.kind !== 'delete') return true;
    await interaction.deferUpdate();
    const deleted = await database.deleteNote(
        interaction.values[0],
        interaction.user.id,
        canModerate(interaction),
        session.playerId
    );
    if (!deleted) {
        return interaction.editReply({
            content: 'That note could not be deleted. You may delete only your own notes unless you have Manage Messages.',
            embeds: [],
            components: []
        });
    }

    await refreshMainEmbedAfterNoteChange(interaction.client, database);
    const profile = await database.getPlayerProfile(session.playerId);
    if (!profile) {
        removeSession(sessionId);
        return interaction.editReply({
            content: 'The note was deleted, but the player record could not be loaded.',
            embeds: [],
            components: []
        });
    }
    const pageCount = Math.max(1, Math.ceil(profile.notes.length / NOTE_PAGE_SIZE));
    session.page = Math.min(session.page, pageCount - 1);
    const payload = createDeletePayload(
        profile,
        interaction.user.id,
        canModerate(interaction),
        session.page,
        sessionId
    );
    if (profile.notes.length === 0) removeSession(sessionId);
    return interaction.editReply(payload);
}

async function handleInteraction(interaction, database) {
    if (!interaction.customId?.startsWith(COMPONENT_PREFIX)) return false;
    if (!database) throw new Error('Records database is not initialized');

    if (interaction.isButton()) return handleButton(interaction, database);
    if (interaction.isModalSubmit()) {
        const parts = interaction.customId.split(':');
        if (parts[1] !== 'modal' || !['lookup', 'write', 'delete'].includes(parts[2])) {
            return false;
        }
        return submitSearch(interaction, database, parts[2]);
    }
    if (interaction.isStringSelectMenu()) return handleSelectMenu(interaction, database);
    return false;
}

module.exports = {
    createPlayerEmbed,
    createMainEmbed,
    createMainComponents,
    handleInteraction,
    publishRecordsEmbedWithClient
};
