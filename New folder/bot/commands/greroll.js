const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { Giveaway } = require('../../database/db');
const { drawWinners, giveawayEmbed, endedTitle } = require('../giveaways');
const { requireCommandAccess } = require('../access');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('greroll')
        .setDescription('Draw a new winner, excluding current winners (admin only)')
        .addStringOption(o => o.setName('message_id').setDescription('Giveaway message id (default: most recently ended)'))
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .setDMPermission(false),
    async execute(interaction) {
        if (!(await requireCommandAccess(interaction, 'greroll'))) return;
        await interaction.deferReply();
        const messageId = (interaction.options.getString('message_id') || '').trim();
        const g = messageId
            ? await Giveaway.findOne({ messageId })
            : await Giveaway.findOne({ status: 'ended' }).sort({ createdAt: -1 });
        if (!g) return interaction.editReply('No giveaway found to reroll.');
        if (g.status === 'active') return interaction.editReply('That giveaway is still active — end it first with /gend.');
        const [winner] = drawWinners(g.entrants, 1, g.winners || []);
        if (!winner) return interaction.editReply('No eligible entrants left to reroll.');
        g.winners.push(winner);
        await g.save();
        try {
            const channel = await interaction.client.channels.fetch(g.channelId);
            const msg = g.messageId ? await channel.messages.fetch(g.messageId).catch(() => null) : null;
            if (msg) {
                const emb = await giveawayEmbed(g, `Winners: ${g.winners.map(w => `<@${w}>`).join(', ')}`);
                emb.setTitle(endedTitle(g));
                await msg.edit({ embeds: [emb] }).catch(() => {});
            }
            await channel.send(`**REROLL — ${g.prize}**\nNew winner: <@${winner}>`).catch(() => {});
        } catch (e) {
            console.error('greroll announce error:', e);
        }
        await interaction.editReply(`Rerolled **${g.prize}** — new winner: <@${winner}>`);
    }
};
