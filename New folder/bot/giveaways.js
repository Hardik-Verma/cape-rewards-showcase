const crypto = require('crypto');
const { EmbedBuilder } = require('discord.js');
const { Giveaway } = require('../database/db');

// Parse "10m", "2h", "3d", "45s" (or plain minutes) -> milliseconds. Null if invalid.
function parseDuration(input) {
    if (input == null) return null;
    const s = String(input).trim().toLowerCase();
    const m = s.match(/^(\d+)\s*([smhd])?$/);
    if (!m) return null;
    const n = parseInt(m[1], 10);
    const unit = m[2] || 'm';
    const mult = { s: 1000, m: 60 * 1000, h: 60 * 60 * 1000, d: 24 * 60 * 60 * 1000 }[unit];
    const ms = n * mult;
    if (!ms || ms < 10 * 1000) return null;
    return ms;
}

function fmtEndsAt(date) {
    const secs = Math.floor(new Date(date).getTime() / 1000);
    return `<t:${secs}:R>`;
}

function totalEntries(g) {
    return (g.entrants || []).reduce((a, e) => a + (e.entries || 0), 0);
}

// Displayed count = real entries + fake padding (social proof only —
// the draw ONLY ever uses real entrants, fakes can never win).
function displayEntries(g) {
    return totalEntries(g) + (g.fakeEntries || 0);
}

// Admin-editable bot texts (Settings → Customization). {placeholders} in CAPS below.
const DEFAULT_BOT_TEXTS = {
    congrats: 'Congrats! You now have {entries} in **{prize}**!',
    remaining: ' You can enter {left} more {leftWord}.',
    lastEntry: ' That was your last entry.',
    expired: 'This code expired. Grab a fresh one on the site.',
    invalid: 'Invalid code. Check for typos — entry codes look like `GVWY-XXXXX-XXXXX`.',
    noGiveaway: 'No active giveaway is linked to this entry yet — keep your code and try again once entries open.',
    limit: 'Entry limit reached (max {max} per user).',
    capeTicket: 'That is a cape code — those are verified through a Discord ticket, not here. Open a ticket and paste the code.',
    notGiveaway: 'That code is not a giveaway entry.',
    used: 'This code has already been used.',
    claim: 'Please {ticket} to claim your reward!',
    impersonation: 'If you impersonate a giveaway winner you will be banned.'
};

let textsCache = { texts: null, at: 0 };
async function getBotTexts() {
    try {
        if (textsCache.texts && Date.now() - textsCache.at < 60 * 1000) return textsCache.texts;
        const { SiteConfig } = require('../database/db');
        const config = await SiteConfig.findOne();
        const custom = (config && config.botTexts) || {};
        const merged = { ...DEFAULT_BOT_TEXTS };
        for (const k of Object.keys(DEFAULT_BOT_TEXTS)) {
            if (typeof custom[k] === 'string' && custom[k].trim()) merged[k] = custom[k];
        }
        textsCache = { texts: merged, at: Date.now() };
        return merged;
    } catch {
        return textsCache.texts || { ...DEFAULT_BOT_TEXTS };
    }
}

function fmt(str, map) {
    let out = String(str);
    for (const [k, v] of Object.entries(map || {})) out = out.split(`{${k}}`).join(String(v));
    return out;
}

let howToEnterCache = { id: '', at: 0 };
async function getHowToEnterChannelId() {
    try {
        if (Date.now() - howToEnterCache.at < 60 * 1000) return howToEnterCache.id;
        const { SiteConfig } = require('../database/db');
        const config = await SiteConfig.findOne();
        howToEnterCache = { id: (config && config.howToEnterChannelId) || '', at: Date.now() };
        return howToEnterCache.id;
    } catch {
        return howToEnterCache.id;
    }
}

async function giveawayEmbed(g, extra) {
    const howto = await getHowToEnterChannelId();
    const howtoLine = howto ? `\nSee <#${howto}> for how to enter!` : '';
    const emb = new EmbedBuilder()
        .setTitle(`GIVEAWAY — ${g.prize}`)
        .setColor(0x5865f2)
        .setDescription('Hosted by: Capeverse' + howtoLine)
        .addFields(
            { name: 'Entries', value: String(displayEntries(g)), inline: true },
            { name: 'Winners', value: String(g.winnerCount), inline: true },
            { name: 'Ends', value: g.status === 'active' ? fmtEndsAt(g.endsAt) : 'Ended', inline: true }
        )
        .setFooter({ text: g.maxPerUser > 0 ? `Max ${g.maxPerUser} ${g.maxPerUser === 1 ? 'entry' : 'entries'} per user` : 'Use the Verify Entry button below to enter' })
        .setTimestamp();
    if (extra) emb.setDescription(`Hosted by: Capeverse${howtoLine}\n${extra}`);
    return emb;
}

// Weighted random draw (crypto), no replacement, skipping excluded userIds.
function drawWinners(entrants, count, exclude = []) {
    const excluded = new Set(exclude);
    const pool = (entrants || [])
        .filter(e => e && e.entries > 0 && !excluded.has(e.userId))
        .map(e => ({ userId: e.userId, entries: e.entries }));
    const winners = [];
    const want = Math.min(count, pool.length);
    while (winners.length < want && pool.length > 0) {
        const total = pool.reduce((a, e) => a + e.entries, 0);
        if (total <= 0) break;
        let r = crypto.randomInt(0, total);
        let idx = 0;
        for (; idx < pool.length; idx++) {
            r -= pool[idx].entries;
            if (r < 0) break;
        }
        if (idx >= pool.length) idx = pool.length - 1;
        winners.push(pool[idx].userId);
        pool.splice(idx, 1);
    }
    return winners;
}

// Title for an ended giveaway. NOTE: mentions do NOT ping inside embed titles,
// so winners stay in the description (clickable) + the announcement message (pings).
function endedTitle(g) {
    return `❌ GIVEAWAY ENDED — ${g.prize}`;
}

async function endGiveaway(client, giveawayId) {
    const g = await Giveaway.findById(giveawayId);
    if (!g || g.status !== 'active') return null;
    g.status = 'ended';
    g.winners = drawWinners(g.entrants, g.winnerCount, []);
    await g.save();

    try {
        const channel = await client.channels.fetch(g.channelId);
        const msg = g.messageId ? await channel.messages.fetch(g.messageId).catch(() => null) : null;
        const winnerLine = g.winners.length > 0
            ? g.winners.map(w => `<@${w}>`).join(', ')
            : 'No valid entries — no winners.';
        if (msg) {
            const emb = await giveawayEmbed(g, `Winners: ${winnerLine}`);
            emb.setTitle(endedTitle(g));
            await msg.edit({ embeds: [emb], components: [] }).catch(() => {});
        }
        const ticketId = await getTicketChannelId();
        const texts = await getBotTexts();
        const claimLine = g.winners.length > 0
            ? fmt(texts.claim, { ticket: ticketId ? `<#${ticketId}>` : 'open a ticket' })
            : null;
        await channel.send(`**GIVEAWAY ENDED — ${g.prize}**\nWinners: ${winnerLine}${claimLine ? `\n${claimLine}` : ''}`).catch(() => {});
        if (g.winners.length > 0 && texts.impersonation && texts.impersonation.trim()) {
            await channel.send(`**${texts.impersonation.trim()}**`).catch(() => {});
        }
    } catch (e) {
        console.error('endGiveaway announce error:', e);
    }
    return g;
}

const timers = new Map();

function scheduleOne(client, g) {
    if (timers.has(String(g._id))) return;
    const delay = new Date(g.endsAt).getTime() - Date.now();
    if (delay <= 0) {
        endGiveaway(client, g._id).catch(e => console.error('giveaway end error:', e));
        return;
    }
    const t = setTimeout(() => {
        timers.delete(String(g._id));
        endGiveaway(client, g._id).catch(e => console.error('giveaway end error:', e));
    }, Math.min(delay, 24 * 60 * 60 * 1000));
    if (t.unref) t.unref();
    timers.set(String(g._id), t);
}

// Recover timers on boot + sweep every minute for anything missed (e.g. downtime).
async function scheduleAll(client) {
    try {
        const active = await Giveaway.find({ status: 'active' });
        active.forEach(g => scheduleOne(client, g));
        console.log(`Giveaway scheduler: tracking ${active.length} active giveaway(s).`);
    } catch (e) {
        console.error('giveaway scheduleAll error:', e);
    }
    setInterval(async () => {
        try {
            const due = await Giveaway.find({ status: 'active', endsAt: { $lte: new Date() } });
            for (const g of due) {
                timers.delete(String(g._id));
                await endGiveaway(client, g._id);
            }
        } catch (e) {
            console.error('giveaway sweep error:', e);
        }
    }, 60 * 1000).unref?.();
}

// Refresh the giveaway message embed so the Entries count updates live
// after every entry (fire-and-forget — never throws).
async function refreshGiveawayMessage(client, giveawayId) {
    try {
        const g = await Giveaway.findById(giveawayId);
        if (!g || g.status !== 'active' || !g.messageId) return;
        const channel = await client.channels.fetch(g.channelId);
        const msg = await channel.messages.fetch(g.messageId).catch(() => null);
        if (msg) await msg.edit({ embeds: [await giveawayEmbed(g)] }).catch(() => {});
    } catch (e) {
        console.error('refreshGiveawayMessage error:', e.message);
    }
}

let ticketCache = { id: '', at: 0 };
async function getTicketChannelId() {
    try {
        if (Date.now() - ticketCache.at < 60 * 1000) return ticketCache.id;
        const { SiteConfig } = require('../database/db');
        const config = await SiteConfig.findOne();
        ticketCache = { id: (config && config.ticketChannelId) || '', at: Date.now() };
        return ticketCache.id;
    } catch {
        return ticketCache.id;
    }
}

module.exports = {
    parseDuration,
    totalEntries,
    displayEntries,
    giveawayEmbed,
    endedTitle,
    drawWinners,
    endGiveaway,
    scheduleAll,
    scheduleOne,
    refreshGiveawayMessage,
    getTicketChannelId,
    getBotTexts,
    fmt,
    DEFAULT_BOT_TEXTS
};
