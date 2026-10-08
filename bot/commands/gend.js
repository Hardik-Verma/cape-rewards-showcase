const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { Giveaway } = require('../../database/db');
const { endGiveaway } = require('../giveaways');
const { requireCommandAccess } = require('../access');

async function pickTarget(messageId) {
    if (messageId) return Giveaway.findOne({ messageId, status: 'active' });
    return Giveaway.findOne({ status: 'active' }).sort({ endsAt: 1 });
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('gend')
        .setDescription('End a giveaway early and draw winners (admin only)')
        .addStringOption(o => o.setName('message_id').setDescription('Giveaway message id (default: soonest-ending active)'))
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .setDMPermission(false),
    async execute(interaction) {
        if (!(await requireCommandAccess(interaction, 'gend'))) return;
        await interaction.deferReply({ ephemeral: true });
        const g = await pickTarget((interaction.options.getString('message_id') || '').trim());
        if (!g) return interaction.editReply('No active giveaway found.');
        const ended = await endGiveaway(interaction.client, g._id);
        const line = ended.winners.length ? ended.winners.map(w => `<@${w}>`).join(', ') : 'no valid entries';
        await interaction.editReply(`Ended **${ended.prize}** — winners: ${line}`);
    }
};
