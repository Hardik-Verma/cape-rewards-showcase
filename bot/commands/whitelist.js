const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { SiteConfig } = require('../../database/db');
const { getWhitelist } = require('../access');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('whitelist')
        .setDescription('Manage who can use admin giveaway commands (admin only)')
        .addSubcommand(s => s.setName('add').setDescription('Whitelist a user')
            .addUserOption(o => o.setName('user').setDescription('User to whitelist').setRequired(true)))
        .addSubcommand(s => s.setName('remove').setDescription('Remove a user from the whitelist')
            .addUserOption(o => o.setName('user').setDescription('User to remove').setRequired(true)))
        .addSubcommand(s => s.setName('list').setDescription('Show the whitelist'))
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .setDMPermission(false),
    async execute(interaction) {
        const sub = interaction.options.getSubcommand();
        await interaction.deferReply({ ephemeral: true });
        if (sub === 'list') {
            const list = await getWhitelist();
            return interaction.editReply(list.length === 0
                ? 'Whitelist is empty (server Administrators always have access).'
                : `Whitelisted: ${list.map(id => `<@${id}>`).join(', ')}`);
        }
        const user = interaction.options.getUser('user');
        if (sub === 'add') {
            await SiteConfig.findOneAndUpdate({}, { $addToSet: { botWhitelist: user.id } }, { upsert: true });
        } else {
            await SiteConfig.findOneAndUpdate({}, { $pull: { botWhitelist: user.id } }, { upsert: true });
        }
        return interaction.editReply(sub === 'add'
            ? `<@${user.id}> whitelisted for admin giveaway commands.`
            : `<@${user.id}> removed from the whitelist.`);
    }
};
