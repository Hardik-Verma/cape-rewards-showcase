const { SlashCommandBuilder } = require('discord.js');
const { Giveaway } = require('../../database/db');
const { displayEntries } = require('../giveaways');
const { requireCommandAccess } = require('../access');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('glist')
        .setDescription('List giveaways and entry counts'),
    async execute(interaction) {
        if (!(await requireCommandAccess(interaction, 'glist'))) return;
        await interaction.deferReply({ ephemeral: true });
        const [active, recent] = await Promise.all([
            Giveaway.find({ status: 'active' }).sort({ endsAt: 1 }).limit(10),
            Giveaway.find({ status: 'ended' }).sort({ createdAt: -1 }).limit(3)
        ]);
        const lines = [];
        if (active.length === 0) lines.push('No active giveaways.');
        for (const g of active) {
            lines.push(`ACTIVE — **${g.prize}** — ${displayEntries(g)} entries — <t:${Math.floor(new Date(g.endsAt).getTime() / 1000)}:R>${g.itemId ? ` — item \`${g.itemId}\`` : ''} — msg \`${g.messageId || '?'}\``);
        }
        for (const g of recent) {
            lines.push(`ENDED — **${g.prize}** — winners: ${g.winners.length ? g.winners.map(w => `<@${w}>`).join(', ') : 'none'}`);
        }
        await interaction.editReply(lines.join('\n').slice(0, 1900));
    }
};
