const mongoose = require('mongoose');

const mongoUri = process.env.MONGODB_URI || 'mongodb://localhost:27017/capeverse';

mongoose.connect(mongoUri)
    .then(() => console.log('Connected to MongoDB database'))
    .catch(err => console.error('Could not connect to MongoDB', err));

const userSchema = new mongoose.Schema({
    username: { type: String, unique: true, required: true },
    email: { type: String, unique: true, sparse: true },
    password_hash: { type: String },
    google_id: { type: String, unique: true, sparse: true },
    is_verified: { type: Boolean, default: false },
    role: { type: String, default: 'user' },
    banned: { type: Boolean, default: false },
    balance: { type: Number, default: 0 },
    tokenVersion: { type: Number, default: 0 },
    created_at: { type: Date, default: Date.now }
});
const User = mongoose.model('User', userSchema);

const itemSchema = new mongoose.Schema({
    id: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    type: { type: String, required: true },
    cost: { type: Number, required: true },
    image: { type: String, required: true },
    stock: { type: Number, default: -1 },
    autoDeliver: { type: Boolean, default: false },
    codePrefix: { type: String, default: '' },
    redeemInstruction: { type: String, default: '' },
    sortOrder: { type: Number, default: 0 },
    category: { type: String, default: '' }
});
const Item = mongoose.model('Item', itemSchema);

const verificationCodeSchema = new mongoose.Schema({
    email: { type: String, required: true, unique: true },
    code: { type: String, required: true },
    expires_at: { type: Date, required: true },
    lastSentAt: { type: Date }
});
const VerificationCode = mongoose.model('VerificationCode', verificationCodeSchema);

const orderSchema = new mongoose.Schema({
    user_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    name: { type: String, required: true },
    itemId: { type: String, default: null },
    token: { type: String, required: true },
    points: { type: Number, default: 0 },
    redeemed: { type: Boolean, default: false },
    redeemed_by: { type: String },
    redeemCode: { type: String, default: null },
    expiresAt: { type: Date, default: null },
    timestamp: { type: Number, required: true }
});
const Order = mongoose.model('Order', orderSchema);

const postbackSchema = new mongoose.Schema({
    // transId is internally namespaced by provider + action to avoid collisions
    // between networks and to allow a chargeback for a previously credited ID.
    transId: { type: String, required: true, unique: true },
    provider: { type: String, default: 'bitcotasks' },
    providerTransId: { type: String, default: '' },
    subId: { type: String, required: true },
    reward: { type: Number, default: 0 },
    offerName: { type: String, default: '' },
    status: { type: Number, default: 1 },
    processedAt: { type: Date, default: Date.now }
});
const Postback = mongoose.model('Postback', postbackSchema);

const giveawaySchema = new mongoose.Schema({
    guildId: { type: String, required: true },
    channelId: { type: String, required: true },
    messageId: { type: String, default: null },
    prize: { type: String, required: true },
    itemId: { type: String, default: null },
    endsAt: { type: Date, required: true },
    winnerCount: { type: Number, default: 1 },
    maxPerUser: { type: Number, default: 0 },
    fakeEntries: { type: Number, default: 0 },
    status: { type: String, default: 'active' },
    entrants: [{ userId: { type: String, required: true }, entries: { type: Number, default: 1 } }],
    winners: [{ type: String }],
    createdBy: { type: String, default: '' },
    createdAt: { type: Date, default: Date.now }
});
const Giveaway = mongoose.model('Giveaway', giveawaySchema);

const siteConfigSchema = new mongoose.Schema({
    discordInviteLink: { type: String, default: 'https://discord.gg/tgCFxYD948' },
    howToEnterChannelId: { type: String, default: '' },
    ticketChannelId: { type: String, default: '' },
    botWhitelist: { type: [String], default: [] },
    botCommandVisibility: { type: mongoose.Schema.Types.Mixed, default: {} },
    // Divider entities: [{ id, name, itemIds: [...] }]. Item membership lives
    // here (not on the item) so dividers are fully independent objects.
    dividers: { type: mongoose.Schema.Types.Mixed, default: [] },
    currencyName: { type: String, default: 'Points' },
    cashoutThreshold: { type: Number, default: 0 },
    offerwallHeight: { type: Number, default: 1600 },
    offerwallPrimaryLabel: { type: String, default: 'Start Tasks' },
    offerwallBackupLabel: { type: String, default: 'Backup Tasks' },
    offerwallAccent: { type: String, default: '#3b82f6' },
    giveawayCodeExpiryHours: { type: Number, default: 1 },
    botTexts: { type: mongoose.Schema.Types.Mixed, default: {} },
    postbackSecret: { type: String, default: '' },
    bitcotasksApiKey: { type: String, default: '' },
    bitcotasksOfferwallUrl: { type: String, default: '' },
    offerwallMeUrl: { type: String, default: '' },
    offerwallMeSecret: { type: String, default: '' },
    tosContent: { type: String, default: '' },
    privacyContent: { type: String, default: '' },
    updatedAt: { type: Date, default: Date.now }
});
const SiteConfig = mongoose.model('SiteConfig', siteConfigSchema);

// Seed default admin if not exists
const seedDatabase = async () => {
    try {
        const adminExists = await User.findOne({ role: 'admin' });
        if (!adminExists) {
            // Bootstrap ONLY from an explicit env secret (never a hardcoded password):
            // set SEED_ADMIN_PASSWORD (min 12 chars), restart once, then REMOVE it.
            const seedPw = process.env.SEED_ADMIN_PASSWORD;
            if (seedPw && seedPw.length >= 12) {
                const bcrypt = require('bcryptjs');
                const hash = await bcrypt.hash(seedPw, 10);
                await User.create({
                    username: 'admin',
                    password_hash: hash,
                    is_verified: true,
                    role: 'admin'
                });
                console.log("Default admin account seeded from SEED_ADMIN_PASSWORD. Remove that variable now.");
            } else {
                console.log("WARNING: no admin user exists. Set SEED_ADMIN_PASSWORD (min 12 chars) and restart once to bootstrap one, then remove it.");
            }
        }

        const itemCount = await Item.countDocuments();
        if (itemCount === 0) {
            await Item.insertMany([
                { id: 'giveaway', name: 'Capeverse Giveaway Entry', type: 'Digital Cosmetic', cost: 50, image: '/logo.png', stock: -1, autoDeliver: true, codePrefix: 'GVWY', redeemInstruction: 'Open Discord and use /redeem with this code to enter.' },
                { id: 'moonlight', name: 'Moonlight Trail Cape', type: 'Digital Cosmetic', cost: 1000, image: '/moonlight.webp', stock: -1 },
                { id: 'crafter', name: 'Crafter Cape', type: 'Digital Cosmetic', cost: 1500, image: '/crafter.webp', stock: -1 }
            ]);
            console.log("Default items seeded.");
        }

        const configExists = await SiteConfig.findOne();
        if (!configExists) {
            await SiteConfig.create({ discordInviteLink: 'https://discord.gg/tgCFxYD948' });
            console.log("Default site config seeded.");
        }
    } catch (err) {
        console.error("Error seeding database:", err);
    }
};

mongoose.connection.once('open', seedDatabase);

module.exports = {
    User,
    Item,
    VerificationCode,
    Order,
    Postback,
    SiteConfig,
    Giveaway
};
