const { Client, GatewayIntentBits, Collection, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder } = require('discord.js');
const db = require('../database/db');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMembers
    ]
});

client.commands = new Collection();

const commandsPath = path.join(__dirname, 'commands');
if (fs.existsSync(commandsPath)) {
    const commandFiles = fs.readdirSync(commandsPath).filter(file => file.endsWith('.js'));

    for (const file of commandFiles) {
        const filePath = path.join(commandsPath, file);
        const command = require(filePath);
        if ('data' in command && 'execute' in command) {
            client.commands.set(command.data.name, command);
        } else {
            console.log(`[WARNING] The command at ${filePath} is missing a required "data" or "execute" property.`);
        }
    }
}

client.once('ready', async () => {
    console.log(`Ready! Logged in as ${client.user.tag}`);
    
    // Auto-register slash commands
    try {
        const { REST, Routes } = require('discord.js');
        const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
        const commandsData = client.commands.map(cmd => cmd.data.toJSON());
        
        console.log(`Started refreshing ${commandsData.length} application (/) commands.`);
        
        const data = await rest.put(
            Routes.applicationCommands(client.user.id),
            { body: commandsData },
        );
        
        console.log(`Successfully reloaded ${data.length} application (/) commands.`);
    } catch (error) {
        console.error('Error registering slash commands:', error);
    }

    // Recover giveaway timers after restarts
    try {
        const { scheduleAll } = require('./giveaways');
        await scheduleAll(client);
    } catch (error) {
        console.error('Error starting giveaway scheduler:', error);
    }
});

client.on('interactionCreate', async interaction => {
    if (interaction.isChatInputCommand()) {
        const command = client.commands.get(interaction.commandName);

        if (!command) {
            console.error(`No command matching ${interaction.commandName} was found.`);
            return;
        }

        try {
            await command.execute(interaction);
        } catch (error) {
            console.error('Command error:', error);
            // Never let a dead/duplicate interaction crash the process.
            // (10062 Unknown interaction = another instance answered first —
            // run ONE bot instance per token.)
            try {
                if (interaction.deferred || interaction.replied) {
                    await interaction.editReply({ content: 'Something went wrong. Try again in a moment.' }).catch(() => {});
                } else {
                    await interaction.reply({ content: 'There was an error while executing this command!', ephemeral: true }).catch(() => {});
                }
            } catch {}
        }
    } else if (interaction.isButton()) {
        // Giveaway Verify Entry button -> ephemeral explainer with a second
        // Verify Entry button (slow users need the extra explanation step).
        if (interaction.customId && interaction.customId.startsWith('gw_enter:')) {
            try {
                const { ActionRowBuilder: Row2, ButtonBuilder: Btn2, ButtonStyle: Style2, EmbedBuilder: Emb2 } = require('discord.js');
                const { Giveaway, SiteConfig } = require('../database/db');
                const gid = interaction.customId.split(':')[1];
                const g = await Giveaway.findById(gid);
                if (!g || g.status !== 'active' || new Date(g.endsAt).getTime() <= Date.now()) {
                    return interaction.reply({ content: 'This giveaway has ended.', ephemeral: true }).catch(() => {});
                }
                let howtoId = '';
                let ticketLine = 'If you experience issues, please open a support ticket.';
                try {
                    const config = await SiteConfig.findOne();
                    if (config && config.howToEnterChannelId) howtoId = config.howToEnterChannelId;
                } catch {}
                const endSecs = Math.floor(new Date(g.endsAt).getTime() / 1000);
                const howtoRef = howtoId ? `<#${howtoId}>` : '#how-to-enter';
                const instructions = [
                    'You must complete a few quick offers to enter.',
                    `See ${howtoRef} to enter!`,
                    g.maxPerUser > 0
                        ? `You can enter up to ${g.maxPerUser} amount of times!`
                        : 'You can enter as many times as you want!'
                ].join('\n');
                const emb = new Emb2()
                    .setTitle('🎉 Giveaway Entry Required')
                    .setColor(0x5865f2)
                    .setDescription('To participate in the giveaway, you must complete a quick offer!')
                    .addFields(
                        { name: '⏳ Expires', value: `<t:${endSecs}:R>`, inline: false },
                        { name: 'Instructions', value: instructions, inline: false }
                    )
                    .setFooter({ text: `${ticketLine}\nCAPEVERSE | Automated Verification System` })
                    .setTimestamp();
                const row = new Row2().addComponents(
                    new Btn2().setCustomId(`gw_verify:${g._id}`).setEmoji('🎉').setStyle(Style2.Primary)
                );
                await interaction.reply({ embeds: [emb], components: [row], ephemeral: true }).catch(() => {});
            } catch (e) {
                console.error('gw_enter button error:', e);
            }
        }
        // Second Verify Entry button (inside the ephemeral message) -> code modal.
        if (interaction.customId && interaction.customId.startsWith('gw_verify:')) {
            try {
                const { Giveaway: GW } = require('../database/db');
                const gid = interaction.customId.split(':')[1];
                const g = await GW.findById(gid);
                if (!g || g.status !== 'active' || new Date(g.endsAt).getTime() <= Date.now()) {
                    return interaction.reply({ content: 'This giveaway has ended.', ephemeral: true }).catch(() => {});
                }
                const modal = new ModalBuilder()
                    .setCustomId(`gw_enter_modal:${g._id}`)
                    .setTitle('🎉');
                const codeInput = new TextInputBuilder()
                    .setCustomId('entry_code')
                    .setLabel('Paste the GVWY code from the site')
                    .setPlaceholder('Buy an entry on capeverse.net, then paste your GVWY code here')
                    .setStyle(TextInputStyle.Short)
                    .setRequired(true);
                modal.addComponents(new ActionRowBuilder().addComponents(codeInput));
                await interaction.showModal(modal);
            } catch (e) {
                console.error('gw_verify button error:', e);
            }
        }
    } else if (interaction.isModalSubmit()) {
        if (interaction.customId && interaction.customId.startsWith('gw_enter_modal:')) {
            try {
                await interaction.deferReply({ ephemeral: true });
                const gid = interaction.customId.split(':')[1];
                const code = interaction.fields.getTextInputValue('entry_code');
                const { enterWithCode } = require('./redeemHelper');
                const res = await enterWithCode(code, interaction.user.id, gid);
                await interaction.editReply({ content: res.message }).catch(() => {});
                if (res.ok && res.giveawayId) {
                    const { refreshGiveawayMessage } = require('./giveaways');
                    refreshGiveawayMessage(interaction.client, res.giveawayId);
                }
            } catch (e) {
                console.error('gw_enter modal error:', e);
                try {
                    if (interaction.deferred) await interaction.editReply({ content: 'Something went wrong. Try again in a moment.' }).catch(() => {});
                } catch {}
            }
        }
    }
});

// Safety net: log instead of crashing on stray async failures.
process.on('unhandledRejection', (err) => {
    console.error('Unhandled rejection (bot stays alive):', err && err.message ? err.message : err);
});

// Only login if token is provided
if (process.env.DISCORD_TOKEN) {
    client.login(process.env.DISCORD_TOKEN);
} else {
    console.log('Skipping Discord bot login (no valid token in .env)');
}

module.exports = client;