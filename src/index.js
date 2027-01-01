const { Client, GatewayIntentBits, Collection, MessageFlags, EmbedBuilder } = require('discord.js');
const fs = require('node:fs');
const path = require('path');
 
const CommandDeployer = require('./utils/deploy_commands.js');
const {
    publishAllWithClient,
    getDatabasePath
} = require('./scripts/publish_leaderboards.js');
const DatabaseManager = require('./utils/database.js');
const {
    refreshDatabase,
    startScheduledRefresh
} = require('./utils/nerf_api.js');
const {
    handleRolePickerInteraction,
    publishRolePickerWithClient
} = require('./scripts/publish_role_picker.js');
const {
    handleInteraction: handleRecordsInteraction,
    publishRecordsEmbedWithClient
} = require('./scripts/records.js');
const {
    handleEngagementInteraction,
    publishEngagementEmbedWithClient
} = require('./scripts/engagement.js');
const dynamicVoice = require('./scripts/dynamic_voice.js');

// Create the client instance
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildVoiceStates
    ]
});

// Load commands into a collection
client.commands = new Collection();
for (const filePath of fs.readdirSync(path.join(__dirname, "user_commands"))) {
	const command = require(`./user_commands/${filePath}`);
	client.commands.set(command.data.name, command);
}

let publishedMessagesRefreshRunning = false;
let leaderboardRefreshStarted = false;
let databaseManager;
let stopApiRefresh = () => {};
async function refreshPublishedMessages() {
    if (publishedMessagesRefreshRunning) return;
    publishedMessagesRefreshRunning = true;
    console.log('[Bot] Updating database-backed messages...');
    try {
        await publishAllWithClient(client);
    } catch (error) {
        console.error('[Leaderboard] Failed to publish:', error);
    }
    try {
        await publishRecordsEmbedWithClient(client, client.db);
    } catch (error) {
        console.error('[Records] Failed to publish:', error);
    }
    try {
        await publishEngagementEmbedWithClient(client, client.db);
    } catch (error) {
        console.error('[Engagement] Failed to publish:', error);
    } finally {
        publishedMessagesRefreshRunning = false;
    }
    console.log('[Bot] Database-backed message update completed.');
}

async function startLeaderboardRefresh() {
    if (leaderboardRefreshStarted) return;
    leaderboardRefreshStarted = true;
    console.log(`[Bot] Logged in as: "${client.user.tag}"`);
    try {
        await refreshDatabase(client.db);
    } catch (error) {
        console.error('[Nerf API] Initial refresh failed:', error);
    }
    stopApiRefresh = startScheduledRefresh(client.db, {
        refreshImmediately: false,
        onRefresh: refreshPublishedMessages
    });
    await refreshPublishedMessages();
    try {
        await publishRolePickerWithClient(client);
    } catch (error) {
        console.error('[Role Picker] Failed to publish:', error);
    }
}

// Discord.js v14 uses clientReady for a fully initialized client.
client.once('clientReady', () => {
    startLeaderboardRefresh().catch(error => {
        console.error('[Leaderboard] Startup refresh failed:', error);
    });
});

client.on('voiceStateUpdate', async (oldState, newState) => {
    await dynamicVoice.onStateUpdated(oldState, newState);
});

// Handle bot interactions
client.on('interactionCreate', async (interaction) => {
    if (interaction.customId?.startsWith('engagement:')) {
        try {
            if (await handleEngagementInteraction(interaction, interaction.client.db)) return;
        } catch (error) {
            console.error('[Engagement] Interaction failed:', error);
            const response = {
                content: 'The engagement graph could not be updated. Please try again later.',
                embeds: [],
                components: []
            };
            if (interaction.deferred || interaction.replied) {
                await interaction.editReply(response);
            } else {
                await interaction.reply({ ...response, flags: MessageFlags.Ephemeral });
            }
        }
        return;
    }

    if (interaction.customId?.startsWith('records:')) {
        try {
            await handleRecordsInteraction(interaction, interaction.client.db);
        } catch (error) {
            console.error('[Records] Interaction failed:', error);
            const response = {
                content: 'The records request could not be completed. Please try again later.',
                embeds: [],
                components: []
            };
            if (interaction.deferred) {
                await interaction.editReply(response);
            } else if (interaction.replied) {
                await interaction.followUp({ ...response, flags: MessageFlags.Ephemeral });
            } else {
                await interaction.reply({ ...response, flags: MessageFlags.Ephemeral });
            }
        }
        return;
    }

    try {
        if (await handleRolePickerInteraction(interaction)) return;
    } catch (error) {
        console.error('[Role Picker] Failed to update role:', error);
        if (!interaction.deferred && !interaction.replied) {
            await interaction.deferUpdate();
        }
        return;
    }

    if (interaction.isButton() || interaction.isModalSubmit()) {
        if (interaction.customId.startsWith('nest:')) {
            const command = interaction.client.commands.get('nest');
            if (!command?.handleInteraction) return;
            await command.handleInteraction(interaction);
            return;
        }

        if (interaction.customId.startsWith('coords:')) {
            const command = interaction.client.commands.get('coords');
            if (!command?.handleInteraction) return;

            try {
                await command.handleInteraction(interaction);
            } catch (error) {
                console.error('[Commands] /coords component interaction failed:', error);
                const response = {
                    content: 'The map could not be updated. Please try again later.',
                    embeds: [],
                    components: []
                };
                if (interaction.isModalSubmit() && interaction.deferred) {
                    await interaction.followUp({ ...response, flags: MessageFlags.Ephemeral });
                } else if (interaction.deferred || interaction.replied) {
                    await interaction.editReply(response);
                } else {
                    await interaction.reply({ ...response, flags: MessageFlags.Ephemeral });
                }
            }
        }
        return;
    }

    if (!interaction.isChatInputCommand()) return;

    // Log the entire slash command used
    const optionValues = interaction.options.data.map(option => option.value).join(' | ');
    const username = interaction.user.username;
    const stringCommand = `/${interaction.commandName} ${optionValues}`;
    console.log(`[Commands] "${username}" => "${stringCommand}"`);

    // Grab the command data from the collection
    const command = interaction.client.commands.get(interaction.commandName);
    if (!command) return;

    try {
        await command.execute(interaction);
    } catch (error) {
        console.error(`[Commands] /${interaction.commandName} failed:`, error);

        const embed = new EmbedBuilder()
            .setColor(0xff0000)
            .setDescription('The command could not be completed. Please try again later.');

        if (interaction.deferred || interaction.replied) {
            await interaction.editReply({
                embeds: [embed], components: []
            });
        } else {
            await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
        }
    }
});

// Uncomment to deploy/unload global slash commands
CommandDeployer.deploySlashCommandsGlobally();

// Launch off!
const token = process.env.DISCORD_TOKEN;
if (!token) {
    console.error('Missing DISCORD_TOKEN environment variable.');
    process.exit(1);
}

async function shutdown(signal) {
    console.log(`[Bot] Shutting down after ${signal}.`);
    stopApiRefresh();
    client.destroy();
    if (databaseManager) await databaseManager.close();
}

process.once('SIGINT', () => {
    shutdown('SIGINT').catch(error => console.error('[Database] Shutdown failed:', error));
});
process.once('SIGTERM', () => {
    shutdown('SIGTERM').catch(error => console.error('[Database] Shutdown failed:', error));
});

async function startBot() {
    databaseManager = new DatabaseManager(getDatabasePath());
    await databaseManager.init();
    client.db = databaseManager;
    await client.login(token);
}

startBot().catch(async error => {
    console.error('[Bot] Startup failed:', error);
    client.destroy();
    if (databaseManager) {
        await databaseManager.close().catch(closeError => {
            console.error('[Database] Failed to close after startup error:', closeError);
        });
    }
    process.exitCode = 1;
});