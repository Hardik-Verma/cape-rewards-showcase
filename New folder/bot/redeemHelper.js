const { Order, Item, Giveaway } = require('../database/db');
const { totalEntries, getBotTexts, fmt } = require('./giveaways');

// Look up a code the same way for /redeem and the modal.
// Returns { order, item, isGiveaway, giveaway } — giveaway is the ACTIVE
// giveaway linked to the item (null when none is running).
async function resolveCode(code) {
    const order = await Order.findOne({ token: code });
    if (!order) return { order: null };
    let item = null;
    if (order.itemId) item = await Item.findOne({ id: order.itemId });
    if (!item && order.name) item = await Item.findOne({ name: order.name });
    const isGiveaway = !!(item && item.autoDeliver);
    let giveaway = null;
    if (isGiveaway && item) {
        giveaway = await Giveaway.findOne({ itemId: item.id, status: 'active' }).sort({ endsAt: 1 });
    }
    return { order, item, isGiveaway, giveaway };
}

// Add one entry for a discord user. Does NOT consume the order — caller marks
// redeemed only on success. Returns { ok, entries } or { error }.
async function addEntry(giveaway, discordUserId) {
    const g = await Giveaway.findById(giveaway._id);
    if (!g || g.status !== 'active') return { error: 'This giveaway has ended.' };
    if (new Date(g.endsAt).getTime() <= Date.now()) return { error: 'This giveaway has ended.' };
    let slot = g.entrants.find(e => e.userId === discordUserId);
    if (g.maxPerUser > 0 && slot && slot.entries >= g.maxPerUser) {
        const T = await getBotTexts();
        return { error: fmt(T.limit, { max: g.maxPerUser }) };
    }
    if (slot) {
        slot.entries += 1;
    } else {
        g.entrants.push({ userId: discordUserId, entries: 1 });
        slot = g.entrants[g.entrants.length - 1];
    }
    await g.save();
    return { ok: true, entries: slot.entries, total: totalEntries(g) };
}

// Full code-entry flow shared by /redeem and the Enter-button modal.
// onlyGiveawayId (optional): reject codes belonging to a different giveaway.
// Returns { ok, message }. Never throws for user-facing cases.
async function enterWithCode(rawCode, discordUserId, onlyGiveawayId = null) {
    const T = await getBotTexts();
    const code = String(rawCode || '').trim().toUpperCase();
    if (!code) return { ok: false, message: 'Please enter your entry code.' };
    const { Order } = require('../database/db');
    const order = await Order.findOne({ token: code });
    if (!order) {
        const cape = await Order.findOne({ redeemCode: code });
        if (cape) {
            return { ok: false, message: T.capeTicket };
        }
        return { ok: false, message: T.invalid };
    }
    if (order.redeemed) {
        return { ok: false, message: T.used };
    }
    if (order.expiresAt && new Date(order.expiresAt).getTime() <= Date.now()) {
        return { ok: false, message: T.expired };
    }
    const { isGiveaway, giveaway } = await resolveCode(code);
    if (!isGiveaway) {
        return { ok: false, message: T.notGiveaway };
    }
    if (!giveaway) {
        return { ok: false, message: T.noGiveaway };
    }
    if (onlyGiveawayId && String(giveaway._id) !== String(onlyGiveawayId)) {
        return { ok: false, message: `That code belongs to a different giveaway (**${giveaway.prize}**).` };
    }
    const res = await addEntry(giveaway, discordUserId);
    if (res.error) {
        return { ok: false, message: res.error };
    }
    order.redeemed = true;
    order.redeemed_by = discordUserId;
    await order.save();
    let message = fmt(T.congrats, {
        entries: `${res.entries} ${res.entries === 1 ? 'entry' : 'entries'}`,
        prize: giveaway.prize
    });
    if (giveaway.maxPerUser > 0) {
        const left = giveaway.maxPerUser - res.entries;
        message += left > 0
            ? fmt(T.remaining, { left, leftWord: left === 1 ? 'time' : 'times' })
            : T.lastEntry;
    }
    return { ok: true, message, giveawayId: giveaway._id };
}

module.exports = { resolveCode, addEntry, enterWithCode };
