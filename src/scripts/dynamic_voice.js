const { ChannelType, PermissionsBitField } = require('discord.js');

const CHANNEL_NAME_OPTIONS = [
    'Steamrollers', 'Honking Noodles', 'Power Rangers', 'Screaming Lizards', 'Headache Inducers',
    'Unpaid Interns', 'Sniper Birds', 'Giggle Killers', 'Power Cows', 'Tacosaurus', 'Murder Ducks',
    'Pachy Police'
];
const CHANNEL_EMOJI_OPTIONS = [
    '🐵', '🦍', '🐶', '🐺', '🦊', '🦝', '🐱', '🦁', '🐯', '🐴', '🦄', '🦓', '🦌', '🦬', '🦂',
    '🐮', '🐷', '🐗', '🐑', '🐪', '🦙', '🦒', '🐘', '🦣', '🦏', '🐭', '🐹', '🐇', '🐿️', '🦫',
    '🦔', '🦇', '🐻', '🐻‍❄️', '🐨', '🐼', '🦥', '🦦', '🦘', '🦃', '🐓', '🐥', '🐧', '🦅', '🦆',
    '🦢', '🦉', '🦩', '🦚', '🦜', '🪿', '🐸', '🐊', '🐢', '🦎', '🐍', '🦕', '🦖', '🐋', '🪳',
    '🐬', '🦭', '🐠', '🐡', '🦈', '🐙', '🦐', '🦞', '🦀', '🪼', '🪱', '🐌', '🦋', '🐛', '🐝',
    '🪲', '🐞', '🦗'
];

const PARENT_CATEGORY_ID = '1578459432101355571';
const LISTENER_CHANNEL_ID = '1587617849675882548';
const SEPARATOR = '⌠';
const FANCY_LOWERCASE = Array.from('𝓪𝓫𝓬𝓭𝓮𝓯𝓰𝓱𝓲𝓳𝓴𝓵𝓶𝓷𝓸𝓹𝓺𝓻𝓼𝓽𝓾𝓿𝔀𝔁𝔂𝔃');
const FANCY_UPPERCASE = Array.from('𝓐𝓑𝓒𝓓𝓔𝓕𝓖𝓗𝓘𝓙𝓚𝓛𝓜𝓝𝓞𝓟𝓠𝓡𝓢𝓣𝓤𝓥𝓦𝓧𝓨𝓩');
const tempChannels = new Map();
const reservedChannelNames = new Set();

const fancyCharacters = new Map([
    ...Array.from('abcdefghijklmnopqrstuvwxyz', (character, index) => [character, FANCY_LOWERCASE[index]]),
    ...Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ', (character, index) => [character, FANCY_UPPERCASE[index]])
]);

function toFancyScript(text) {
    return Array.from(text, character => fancyCharacters.get(character) || character).join('');
}

function formatChannelName(name, emoji) {
    return `${emoji}${SEPARATOR}${toFancyScript(name)}`;
}

function chooseChannelName(guild) {
    const options = CHANNEL_NAME_OPTIONS.flatMap(name =>
        CHANNEL_EMOJI_OPTIONS.map(emoji => ({
            channelName: formatChannelName(name, emoji)
        }))
    );
    const occupiedNames = new Set(
        guild.channels.cache
            .filter(channel => channel.parentId === PARENT_CATEGORY_ID)
            .map(channel => channel.name)
    );
    const availableOptions = options.filter(option =>
        !occupiedNames.has(option.channelName) && !reservedChannelNames.has(option.channelName)
    );
    const candidates = availableOptions.length > 0 ? availableOptions : options;

    return candidates[Math.floor(Math.random() * candidates.length)];
}

async function createTempVoiceChannel(newState) {
    const { member, guild } = newState;
    let option;
    let channel;
    try {
        option = chooseChannelName(guild);
        reservedChannelNames.add(option.channelName);
        channel = await guild.channels.create({
            name: option.channelName,
            type: ChannelType.GuildVoice,
            parent: PARENT_CATEGORY_ID,
            permissionOverwrites: [
                {
                    id: member.id,
                    allow: [
                        PermissionsBitField.Flags.ViewChannel,
                        PermissionsBitField.Flags.Connect
                    ]
                },
                {
                    id: guild.client.user.id,
                    allow: [
                        PermissionsBitField.Flags.ViewChannel,
                        PermissionsBitField.Flags.Connect,
                        PermissionsBitField.Flags.ManageChannels,
                        PermissionsBitField.Flags.MoveMembers
                    ]
                }
            ]
        });
        tempChannels.set(channel.id, channel);
        await member.voice.setChannel(channel);
    } catch (error) {
        if (channel) {
            if (channel.members.size === 0) {
                try {
                    await channel.delete();
                    tempChannels.delete(channel.id);
                    reservedChannelNames.delete(option.channelName);
                } catch (deleteError) {
                    tempChannels.set(channel.id, channel);
                    console.error('[Dynamic Voice] Failed to delete an unused channel:', deleteError);
                }
            } else {
                tempChannels.set(channel.id, channel);
            }
        } else if (option) {
            reservedChannelNames.delete(option.channelName);
        }
        console.error('[Dynamic Voice] Failed to prepare or create a temporary channel:', error);
    }
}

async function closeEmptyChannel(oldState) {
    const channel = tempChannels.get(oldState.channelId);
    if (!channel || channel.members.size > 0) return;

    try {
        await channel.delete();
        tempChannels.delete(channel.id);
        reservedChannelNames.delete(channel.name);
    } catch (error) {
        console.error('[Dynamic Voice] Failed to delete an empty temporary channel:', error);
    }
}

module.exports = {
    formatChannelName,
    async onStateUpdated(oldState, newState) {
        if (newState.guild.id !== process.env.GUILD_ID) return;

        if (
            oldState.channelId !== newState.channelId
            && newState.channelId === LISTENER_CHANNEL_ID
            && newState.member
            && !newState.member.user.bot
        ) {
            await createTempVoiceChannel(newState);
        }

        if (oldState.channelId !== newState.channelId) {
            await closeEmptyChannel(oldState);
        }
    }
};
