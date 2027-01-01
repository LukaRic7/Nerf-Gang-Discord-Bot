function getInteractionLog(interaction) {
    const details = {
        type: interaction.constructor.name,
        username: interaction.user.username,
        userId: interaction.user.id,
        guildId: interaction.guildId,
        channelId: interaction.channelId
    };

    if (
        interaction.isChatInputCommand?.()
        || interaction.isContextMenuCommand?.()
        || interaction.isAutocomplete?.()
    ) {
        details.command = interaction.commandName;
        details.options = interaction.options?.data;
    }

    if (interaction.targetId) details.targetId = interaction.targetId;
    if (interaction.customId) details.customId = interaction.customId;
    if (Array.isArray(interaction.values)) details.values = interaction.values;

    if (interaction.isModalSubmit?.()) {
        details.modalFields = Array.from(
            interaction.fields.fields.values(),
            field => field.customId
        );
    }

    return details;
}

function logInteraction(interaction) {
    console.log(`[Interactions] ${JSON.stringify(getInteractionLog(interaction))}`);
}

module.exports = { getInteractionLog, logInteraction };
