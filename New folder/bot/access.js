const { SiteConfig } = require('../database/db');

// Per-command visibility modes: 'public' (everyone sees + can run) or
// 'whitelist' (hidden from everyone except whitelisted users + server admins).
const DEFAULT_MODES = {
    gstart: 'whitelist',
    gend: 'whitelist',
    greroll: 'whitelist',
    glink: 'whitelist',
    gboost: 'whitelist',
    glist: 'public',
    redeem: 'public'
};

const MANAGED_COMMANDS = ['gstart', 'gend', 'greroll', 'glink', 'gboost', 'glist', 'redeem'];

async function getWhitelist() {
    try {
        const config = await SiteConfig.findOne();
        return (config && config.botWhitelist) || [];
    } catch {
        return [];
    }
}

async function getModes() {
    try {
        const config = await SiteConfig.findOne();
        return { ...DEFAULT_MODES, ...((config && config.botCommandVisibility) || {}) };
    } catch {
        return { ...DEFAULT_MODES };
    }
}

async function getMode(name) {
    return (await getModes())[name] || 'public';
}

// Strict whitelist: ONLY listed users pass. The guild owner always passes
// (lockout insurance). Server admins must whitelist themselves via /whitelist.
async function isBotWhitelisted(userId, interaction) {
    try {
        if (interaction && interaction.guild && interaction.guild.ownerId === userId) return true;
    } catch {}
    return (await getWhitelist()).includes(userId);
}

// Gate for admin commands. Replies (ephemeral) on denial. Returns true if allowed.
async function requireAccess(interaction) {
    if (await isBotWhitelisted(interaction.user.id, interaction)) return true;
    try {
        await interaction.reply({ content: 'You are not whitelisted to use this command.', ephemeral: true });
    } catch {}
    return false;
}

// Mode-aware gate: public commands pass through, whitelist commands need access.
async function requireCommandAccess(interaction, name) {
    if ((await getMode(name)) === 'public') return true;
    return requireAccess(interaction);
}

module.exports = { getWhitelist, getModes, getMode, isBotWhitelisted, requireAccess, requireCommandAccess, DEFAULT_MODES, MANAGED_COMMANDS };
