const { SlashCommandBuilder } = require('discord.js');
const { enterWithCode } = require('../redeemHelper');
const { requireCommandAccess } = require('../access');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('redeem')
        .setDescription('Enter a giveaway with your entry code')
        .addStringOption(option =>
            option.setName('code')
                .setDescription('The GVWY entry code from the site')
                .setRequired(true)),
    async execute(interaction) {
        const code = interaction.options.getString('code');

        if (!(await requireCommandAccess(interaction, 'redeem'))) return;
        await interaction.deferReply({ ephemeral: true });

        try {
            const res = await enterWithCode(code, interaction.user.id);
            await interaction.editReply({ content: res.message });
            if (res.ok && res.giveawayId) {
                const { refreshGiveawayMessage } = require('../giveaways');
                refreshGiveawayMessage(interaction.client, res.giveawayId);
            }
        } catch (err) {
            console.error('Error during redeem:', err);
            await interaction.editReply({ content: 'Something went wrong. Try again in a moment.' });
        }
    },
};
