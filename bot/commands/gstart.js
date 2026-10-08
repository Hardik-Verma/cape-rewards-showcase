const { SlashCommandBuilder, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { requireCommandAccess } = require('../access');
const { Giveaway, Item } = require('../../database/db');
const { parseDuration, giveawayEmbed, scheduleOne } = require('../giveaways');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('gstart')
        .setDescription('Start a giveaway (admin only)')
        .addStringOption(o => o.setName('duration').setDescription('How long: 10m, 2h, 3d, 90d… (min 10s, no max)').setRequired(true))
        .addIntegerOption(o => o.setName('winners').setDescription('Number of winners').setRequired(true).setMinValue(1).setMaxValue(25))
        .addStringOption(o => o.setName('prize').setDescription('What is being given away').setRequired(true).setMaxLength(200))
        .addIntegerOption(o => o.setName('max_per_user').setDescription('Max entries per user (0 = unlimited)').setMinValue(0).setMaxValue(100))
        .addIntegerOption(o => o.setName('fake_entries').setDescription('Starting displayed entry boost').setMinValue(0).setMaxValue(1000000))
        .addStringOption(o => o.setName('item').setDescription('Shop item id whose entry codes feed this giveaway (e.g. giveaway)'))
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .setDMPermission(false),
    async execute(interaction) {
        if (!(await requireCommandAccess(interaction, 'gstart'))) return;
        const ms = parseDuration(interaction.options.getString('duration'));
        if (!ms) return interaction.reply({ content: 'Invalid duration. Use like `10m`, `2h`, `3d`, `90d` (min 10s, no max).', ephemeral: true });
        const winnerCount = interaction.options.getInteger('winners');
        const prize = interaction.options.getString('prize').trim();
        const maxPerUser = interaction.options.getInteger('max_per_user') ?? 0;
        const itemId = (interaction.options.getString('item') || '').trim() || null;
        if (itemId) {
            const item = await Item.findOne({ id: itemId });
            if (!item) return interaction.reply({ content: `No shop item with id \`${itemId}\`.`, ephemeral: true });
        }

        await interaction.deferReply();
        const g = await Giveaway.create({
            guildId: interaction.guildId,
            channelId: interaction.channelId,
            prize,
            itemId,
            endsAt: new Date(Date.now() + ms),
            winnerCount,
            maxPerUser,
            fakeEntries: interaction.options.getInteger('fake_entries') ?? 0,
            status: 'active',
            entrants: [],
            winners: [],
            createdBy: interaction.user.id
        });

        const enterRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId(`gw_enter:${g._id}`)
                .setLabel('Verify Entry')
                .setEmoji('🎉')
                .setStyle(ButtonStyle.Primary),
            new ButtonBuilder()
                .setCustomId(`gw_howto:${g._id}`)
                .setLabel('How to enter')
                .setStyle(ButtonStyle.Secondary)
        );
        const msg = await interaction.channel.send({ embeds: [await giveawayEmbed(g)], components: [enterRow] });
        g.messageId = msg.id;
        await g.save();
        try { scheduleOne(interaction.client, g); } catch (e) { console.error('gstart schedule error:', e); }

        await interaction.editReply(`Giveaway started — ends <t:${Math.floor(g.endsAt.getTime() / 1000)}:R>${itemId ? `, linked to shop item \`${itemId}\`` : ''}.`);
    }
};
