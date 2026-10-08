const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { Giveaway } = require('../../database/db');
const { displayEntries, giveawayEmbed } = require('../giveaways');
const { requireCommandAccess } = require('../access');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('gboost')
        .setDescription('Boost the displayed entry count (admin only)')
        .addIntegerOption(o => o.setName('count').setDescription('Entries to display').setRequired(true).setMinValue(0).setMaxValue(1000000))
        .addStringOption(o => o.setName('message_id').setDescription('Giveaway message id (default: soonest-ending active)'))
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .setDMPermission(false),
    async execute(interaction) {
        if (!(await requireCommandAccess(interaction, 'gboost'))) return;
        await interaction.deferReply({ ephemeral: true });
        const messageId = (interaction.options.getString('message_id') || '').trim();
        const g = messageId
            ? await Giveaway.findOne({ messageId })
            : await Giveaway.findOne({ status: 'active' }).sort({ endsAt: 1 });
        if (!g) return interaction.editReply('No giveaway found.');
        g.fakeEntries = interaction.options.getInteger('count');
        await g.save();
        if (g.status === 'active') {
            try {
                const channel = await interaction.client.channels.fetch(g.channelId);
                const msg = g.messageId ? await channel.messages.fetch(g.messageId).catch(() => null) : null;
                if (msg) await msg.edit({ embeds: [await giveawayEmbed(g)] }).catch(() => {});
            } catch (e) {
                console.error('gboost embed update error:', e);
            }
        }
        await interaction.editReply(`Display entries for **${g.prize}** now show **${displayEntries(g)}**. The draw still uses real entrants only.`);
    }
};
