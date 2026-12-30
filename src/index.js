const { Client, GatewayIntentBits, Collection, MessageFlags, EmbedBuilder } = require('discord.js');
const fs = require('node:fs');
const path = require('path');
 
const CommandDeployer = require('./utils/deploy_commands.js');
const {
    publishAllWithClient,
    UPDATE_INTERVAL_MS
} = require('./scripts/publish_leaderboards.js');
const {
    handleRolePickerInteraction,
    publishRolePickerWithClient
} = require('./scripts/publish_role_picker.js');
const dynamicVoice = require('./scripts/dynamic_voice.js');

// Create the client instance
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildExpressions
    ]
});

// Load commands into a collection
client.commands = new Collection();
for (const filePath of fs.readdirSync(path.join(__dirname, "user_commands"))) {
	const command = require(`./user_commands/${filePath}`);
	client.commands.set(command.data.name, command);
}

let leaderboardRefreshRunning = false;
let leaderboardRefreshStarted = false;
async function refreshLeaderboards() {
    if (leaderboardRefreshRunning) return;
    leaderboardRefreshRunning = true;
    console.log('[Leaderboard] Starting refresh...');
    try {
        await publishAllWithClient(client);
        console.log('[Leaderboard] Refresh completed.');
    } catch (error) {
        console.error('[Leaderboard] Failed to publish:', error);
    } finally {
        leaderboardRefreshRunning = false;
    }
}

async function startLeaderboardRefresh() {
    if (leaderboardRefreshStarted) return;
    leaderboardRefreshStarted = true;
    console.log(`[Bot] Logged in as: "${client.user.tag}"`);
    await refreshLeaderboards();
    try {
        await publishRolePickerWithClient(client);
    } catch (error) {
        console.error('[Role Picker] Failed to publish:', error);
    }
    const refreshTimer = setInterval(refreshLeaderboards, UPDATE_INTERVAL_MS);
    refreshTimer.unref?.();
}

// Discord.js v14 uses clientReady for a fully initialized client.
client.once('clientReady', startLeaderboardRefresh);

client.on('voiceStateUpdate', async (oldState, newState) => {
    await dynamicVoice.onStateUpdated(oldState, newState);
});

// Handle bot interactions
client.on('interactionCreate', async (interaction) => {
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

        const replyEmbeds = interaction.client.db
            ? [await addDatabaseFooter(embed, interaction.client.db)]
            : [embed];

        if (interaction.deferred || interaction.replied) {
            await interaction.editReply({
                embeds: replyEmbeds, components: []
            });
        } else {
            await interaction.reply({ embeds: replyEmbeds, flags: MessageFlags.Ephemeral });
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

client.login(token);