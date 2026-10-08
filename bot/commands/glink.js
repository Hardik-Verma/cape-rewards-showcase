const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { Giveaway, Item } = require('../../database/db');
const { requireCommandAccess } = require('../access');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('glink')
        .setDescription('Link a shop item to a running giveaway (admin only)')
        .addStringOption(o => o.setName('item').setDescription('Shop item id (e.g. giveaway)').setRequired(true))
        .addStringOption(o => o.setName('message_id').setDescription('Giveaway message id (default: soonest-ending active)'))
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .setDMPermission(false),
    async execute(interaction) {
        if (!(await requireCommandAccess(interaction, 'glink'))) return;
        await interaction.deferReply({ ephemeral: true });
        const itemId = interaction.options.getString('item').trim();
        const item = await Item.findOne({ id: itemId });
        if (!item) return interaction.editReply(`No shop item with id \`${itemId}\`.`);
        const messageId = (interaction.options.getString('message_id') || '').trim();
        const g = messageId
            ? await Giveaway.findOne({ messageId, status: 'active' })
            : await Giveaway.findOne({ status: 'active' }).sort({ endsAt: 1 });
        if (!g) return interaction.editReply('No active giveaway found to link.');
        g.itemId = itemId;
        await g.save();
        await interaction.editReply(`Linked shop item \`${itemId}\` (**${item.name}**) to giveaway **${g.prize}**. Its entry codes now feed this giveaway.`);
    }
};
