const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { User, Item, VerificationCode, Order, Postback, SiteConfig } = require('../database/db');
const { OAuth2Client } = require('google-auth-library');
const { parseOfferwallUrl, normalizeOfferwallProvider, verifyOfferwallSignature, buildPostbackRecordId } = require('../utils/offerwall');
const multer = require('multer');
const multipartNone = multer({ limits: { fields: 24, fieldNameSize: 100, fieldSize: 2048 } }).none();
// Bitcotasks may send multipart/form-data, which express.json()/urlencoded cannot parse.
// Only invoke multer for multipart callbacks; reject file uploads by using .none().
const parseMultipart = (req, res, next) => {
    const ct = (req.headers['content-type'] || '').toLowerCase();
    if (ct.includes('multipart/form-data')) return multipartNone(req, res, next);
    next();
};
const JWT_SECRET = process.env.JWT_SECRET || 'capeverse-super-secret-key';
const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

// Public config endpoint (no auth) - used by login, register, claim, history pages
router.get('/config', async (req, res) => {
    let discordInviteLink = process.env.DISCORD_INVITE_LINK || 'https://discord.gg/tgCFxYD948';
    let currencyName = 'Points';
    let cashoutThreshold = 0;
    let offerwallHeight = 1600;
    let offerwallPrimaryLabel = 'Start Tasks';
    let offerwallBackupLabel = 'Backup Tasks';
    let offerwallAccent = '#3b82f6';
    let offerwallValid = false;
    let offerwallMeValid = false;
    try {
        const config = await SiteConfig.findOne();
        if (config && config.discordInviteLink) discordInviteLink = config.discordInviteLink;
        if (config && config.currencyName) currencyName = config.currencyName;
        if (config && Number.isFinite(config.cashoutThreshold)) cashoutThreshold = config.cashoutThreshold;
        if (config && Number.isFinite(config.offerwallHeight) && config.offerwallHeight > 0) offerwallHeight = config.offerwallHeight;
        if (config?.offerwallPrimaryLabel) offerwallPrimaryLabel = config.offerwallPrimaryLabel;
        if (config?.offerwallBackupLabel) offerwallBackupLabel = config.offerwallBackupLabel;
        if (config?.offerwallAccent) offerwallAccent = config.offerwallAccent;

        const bcRaw = config?.bitcotasksOfferwallUrl || process.env.BITCOTASKS_URL || '';
        offerwallValid = !!parseOfferwallUrl(bcRaw);
        offerwallMeValid = !!parseOfferwallUrl(config?.offerwallMeUrl || '');
    } catch (e) {
        console.error('Error loading site config:', e);
    }
    res.json({
        googleClientId: process.env.GOOGLE_CLIENT_ID || '',
        discordInviteLink,
        currencyName,
        cashoutThreshold,
        offerwallHeight,
        offerwallPrimaryLabel,
        offerwallBackupLabel,
        offerwallAccent,
        offerwallValid,
        offerwallMeValid
    });
});

// Server-side only helper: build the selected offerwall URL. API keys stay out of public config.
async function buildOfferwallUrl(userId, provider) {
    try {
        const config = await SiteConfig.findOne();
        const raw = provider === 'offerwallme'
            ? config?.offerwallMeUrl
            : (config?.bitcotasksOfferwallUrl || process.env.BITCOTASKS_URL);
        if (!raw) return { valid: false, reason: 'empty' };
        const parsed = parseOfferwallUrl(raw);
        if (!parsed) return { valid: false, reason: 'invalid_config' };
        return {
            valid: true,
            url: `${parsed.origin}/offerwall/${parsed.key}/${encodeURIComponent(String(userId))}`
        };
    } catch (e) {
        console.error('Error building offerwall URL:', e);
        return { valid: false, reason: 'error' };
    }
}

// Safe status check (no secret data) so the page can show a config warning
router.get('/offerwall/status', authenticateToken, async (req, res) => {
    const provider = normalizeOfferwallProvider(req.query.provider || 'bitcotasks');
    if (!provider) return res.status(400).json({ valid: false, reason: 'unknown_provider' });
    try {
        const built = await buildOfferwallUrl('check', provider);
        if (!built.valid) return res.json({ valid: false, reason: built.reason });
        res.json({ valid: true, provider });
    } catch (e) {
        console.error('Offerwall status check failed:', e);
        res.status(500).json({ valid: false, reason: 'error' });
    }
});

// Short-lived, offerwall-scoped ticket — keeps the user's session JWT out of the iframe URL.
router.get('/offerwall/ticket', authenticateToken, (req, res) => {
    if (!req.user?.id || !mongoose.Types.ObjectId.isValid(String(req.user.id))) {
        return res.status(401).json({ error: 'Invalid user session' });
    }
    const ticket = jwt.sign({ id: String(req.user.id), scope: 'offerwall' }, JWT_SECRET, { expiresIn: '2m' });
    res.set('Cache-Control', 'no-store');
    res.json({ ticket });
});

// Offerwall gateway keeps provider selection and URL construction server-side.
router.get('/offerwall/go', async (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    // Preserve only the originating site, as recommended by standard cross-origin policy.
    res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.set('X-Robots-Tag', 'noindex, nofollow');

    const provider = normalizeOfferwallProvider(req.query.provider || 'bitcotasks');
    if (!provider) return res.status(400).send('Unknown offerwall provider');
    const raw = req.query.ticket || (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || '';
    if (!raw) return res.status(401).send('Not authorized');

    let userId;
    try {
        const payload = jwt.verify(raw, JWT_SECRET);
        if (payload.scope !== 'offerwall' || !mongoose.Types.ObjectId.isValid(String(payload.id || ''))) {
            return res.status(403).send('Invalid offerwall ticket');
        }
        userId = String(payload.id);
    } catch (e) {
        return res.status(401).send('Not authorized');
    }

    const built = await buildOfferwallUrl(userId, provider);
    if (!built.valid) return res.status(500).send('Offerwall is not configured correctly.');
    res.redirect(302, built.url);
});

// GET site config (public-safe fields; only what's needed by logged-in admins)
router.get('/config/site', authenticateToken, async (req, res) => {
    try {
        const config = await SiteConfig.findOne();
        res.json({
            success: true,
            discordInviteLink: (config && config.discordInviteLink) || process.env.DISCORD_INVITE_LINK || '',
            howToEnterChannelId: (config && config.howToEnterChannelId) || '',
            ticketChannelId: (config && config.ticketChannelId) || ''
        });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

// POST site config (admin only) - invite link and/or channel ids
router.post('/config/site', authenticateAdmin, async (req, res) => {
    const { discordInviteLink, howToEnterChannelId, ticketChannelId } = req.body;
    const update = { updatedAt: Date.now() };
    if (discordInviteLink !== undefined) {
        if (!discordInviteLink || !/^https?:\/\//.test(discordInviteLink)) {
            return res.status(400).json({ error: 'A valid invite link (http/https) is required' });
        }
        update.discordInviteLink = discordInviteLink;
    }
    if (howToEnterChannelId !== undefined) {
        const id = String(howToEnterChannelId).trim();
        if (id && !/^\d{15,25}$/.test(id)) {
            return res.status(400).json({ error: 'Channel ID must be the numeric channel id' });
        }
        update.howToEnterChannelId = id;
    }
    if (ticketChannelId !== undefined) {
        const id = String(ticketChannelId).trim();
        if (id && !/^\d{15,25}$/.test(id)) {
            return res.status(400).json({ error: 'Channel ID must be the numeric channel id' });
        }
        update.ticketChannelId = id;
    }
    try {
        await SiteConfig.findOneAndUpdate({}, update, { upsert: true, new: true });
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

// POST postback secret (admin only) - stores the Bitcotasks Secret Key used for MD5 signature verification
router.post('/config/postback', authenticateAdmin, async (req, res) => {
    const { postbackSecret } = req.body;
    if (!postbackSecret || postbackSecret.length < 6) {
        return res.status(400).json({ error: 'A secret key of at least 6 characters is required' });
    }
    try {
        await SiteConfig.findOneAndUpdate(
            {},
            { postbackSecret, updatedAt: Date.now() },
            { upsert: true, new: true }
        );
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

// GET Bitcotasks config (admin only)
router.get('/config/bitcotasks', authenticateAdmin, async (req, res) => {
    try {
        const config = await SiteConfig.findOne();
        res.json({
            success: true,
            apiKey: (config && config.bitcotasksApiKey) || '',
            offerwallUrl: (config && config.bitcotasksOfferwallUrl) || '',
            postbackSecret: (config && config.postbackSecret) || ''
        });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

// POST Bitcotasks config (admin only)
router.post('/config/bitcotasks', authenticateAdmin, async (req, res) => {
    const { apiKey, offerwallUrl, postbackSecret } = req.body;
    const parsedUrl = parseOfferwallUrl(offerwallUrl);
    if (!parsedUrl) return res.status(400).json({ error: 'Enter the HTTPS Offerwall URL from Bitcotasks, including /offerwall/ and the real API key.' });
    if (typeof postbackSecret !== 'string' || postbackSecret.trim().length < 6) {
        return res.status(400).json({ error: 'Enter the Bitcotasks Secret Key (at least 6 characters).' });
    }
    try {
        await SiteConfig.findOneAndUpdate(
            {},
            {
                bitcotasksApiKey: typeof apiKey === 'string' ? apiKey.trim() : parsedUrl.key,
                bitcotasksOfferwallUrl: offerwallUrl.trim(),
                postbackSecret: postbackSecret.trim(),
                updatedAt: Date.now()
            },
            { upsert: true, new: true, runValidators: true }
        );
        res.json({ success: true });
    } catch (e) {
        console.error('Error saving Bitcotasks config:', e);
        res.status(500).json({ error: 'Database error' });
    }
});

// GET Offerwall.me config (admin only)
router.get('/config/offerwallme', authenticateAdmin, async (req, res) => {
    try {
        const config = await SiteConfig.findOne();
        res.json({
            success: true,
            offerwallUrl: (config && config.offerwallMeUrl) || '',
            postbackSecret: (config && config.offerwallMeSecret) || ''
        });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

// POST Offerwall.me config (admin only)
router.post('/config/offerwallme', authenticateAdmin, async (req, res) => {
    const { offerwallUrl, postbackSecret } = req.body;
    if (!parseOfferwallUrl(offerwallUrl)) {
        return res.status(400).json({ error: 'Enter the HTTPS Offerwall.me URL from My Apps, including /offerwall/ and the real API key.' });
    }
    if (typeof postbackSecret !== 'string' || postbackSecret.trim().length < 6) {
        return res.status(400).json({ error: 'Enter the Offerwall.me Secret Key (at least 6 characters).' });
    }
    try {
        await SiteConfig.findOneAndUpdate(
            {},
            {
                offerwallMeUrl: offerwallUrl.trim(),
                offerwallMeSecret: postbackSecret.trim(),
                updatedAt: Date.now()
            },
            { upsert: true, new: true, runValidators: true }
        );
        res.json({ success: true });
    } catch (e) {
        console.error('Error saving Offerwall.me config:', e);
        res.status(500).json({ error: 'Database error' });
    }
});

// GET full customization (admin only): site tunables + bot texts + bot access
router.get('/config/customization', authenticateAdmin, async (req, res) => {
    try {
        const config = await SiteConfig.findOne();
        const { DEFAULT_BOT_TEXTS } = require('../bot/giveaways');
        res.json({
            success: true,
            site: {
                currencyName: (config && config.currencyName) || 'Points',
                cashoutThreshold: (config && Number.isFinite(config.cashoutThreshold)) ? config.cashoutThreshold : 0,
                offerwallHeight: (config && Number.isFinite(config.offerwallHeight)) ? config.offerwallHeight : 1600,
                offerwallPrimaryLabel: (config && config.offerwallPrimaryLabel) || 'Start Tasks',
                offerwallBackupLabel: (config && config.offerwallBackupLabel) || 'Backup Tasks',
                offerwallAccent: (config && config.offerwallAccent) || '#3b82f6',
                giveawayCodeExpiryHours: (config && Number.isFinite(config.giveawayCodeExpiryHours)) ? config.giveawayCodeExpiryHours : 1
            },
            botTexts: { ...DEFAULT_BOT_TEXTS, ...((config && config.botTexts) || {}) },
            botTextKeys: Object.keys(DEFAULT_BOT_TEXTS)
        });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

// POST customization (admin only): { site: {...} } and/or { botTexts: {...} }
router.post('/config/customization', authenticateAdmin, async (req, res) => {
    const { site, botTexts } = req.body || {};
    const update = { updatedAt: Date.now() };
    try {
        if (site && typeof site === 'object') {
            if (site.currencyName !== undefined) {
                const v = String(site.currencyName).trim().slice(0, 20);
                if (!v) return res.status(400).json({ error: 'Currency name is required' });
                update.currencyName = v;
            }
            if (site.cashoutThreshold !== undefined) {
                const v = parseFloat(site.cashoutThreshold);
                if (!Number.isFinite(v) || v < 0) return res.status(400).json({ error: 'Invalid cashout threshold' });
                update.cashoutThreshold = v;
            }
            if (site.offerwallHeight !== undefined) {
                const v = parseInt(site.offerwallHeight, 10);
                if (!Number.isFinite(v) || v < 400 || v > 4000) return res.status(400).json({ error: 'Offerwall height must be 400–4000' });
                update.offerwallHeight = v;
            }
            if (site.offerwallPrimaryLabel !== undefined) {
                const v = String(site.offerwallPrimaryLabel).trim().slice(0, 30);
                if (!v) return res.status(400).json({ error: 'Primary task label is required' });
                update.offerwallPrimaryLabel = v;
            }
            if (site.offerwallBackupLabel !== undefined) {
                const v = String(site.offerwallBackupLabel).trim().slice(0, 30);
                if (!v) return res.status(400).json({ error: 'Backup task label is required' });
                update.offerwallBackupLabel = v;
            }
            if (site.offerwallAccent !== undefined) {
                const v = String(site.offerwallAccent).trim().toLowerCase();
                if (!/^#[0-9a-f]{6}$/.test(v)) return res.status(400).json({ error: 'Offerwall accent must be a 6-digit hex color' });
                update.offerwallAccent = v;
            }
            if (site.giveawayCodeExpiryHours !== undefined) {
                const v = parseFloat(site.giveawayCodeExpiryHours);
                if (!Number.isFinite(v) || v <= 0 || v > 720) return res.status(400).json({ error: 'Code expiry must be 0–720 hours' });
                update.giveawayCodeExpiryHours = v;
            }
        }
        if (botTexts && typeof botTexts === 'object') {
            const { DEFAULT_BOT_TEXTS } = require('../bot/giveaways');
            const clean = {};
            for (const k of Object.keys(DEFAULT_BOT_TEXTS)) {
                // Empty string = revert to default (key dropped).
                if (typeof botTexts[k] === 'string' && botTexts[k].trim()) {
                    clean[k] = botTexts[k].trim().slice(0, 500);
                }
            }
            update.botTexts = clean;
        }
        await SiteConfig.findOneAndUpdate({}, update, { upsert: true, new: true });
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

// GET bot access config (admin only): whitelist + per-command visibility
router.get('/config/bot-access', authenticateAdmin, async (req, res) => {
    try {
        const config = await SiteConfig.findOne();
        const { DEFAULT_MODES, MANAGED_COMMANDS } = require('../bot/access');
        res.json({
            success: true,
            whitelist: (config && config.botWhitelist) || [],
            modes: { ...DEFAULT_MODES, ...((config && config.botCommandVisibility) || {}) },
            commands: MANAGED_COMMANDS
        });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

// POST bot access config (admin only): { action: 'add'|'remove', userId } or { modes: { cmd: 'public'|'whitelist' } }
router.post('/config/bot-access', authenticateAdmin, async (req, res) => {
    const { action, userId, modes } = req.body;
    try {
        if (action === 'add' && userId) {
            if (!/^\d{15,25}$/.test(String(userId).trim())) {
                return res.status(400).json({ error: 'User ID must be numeric' });
            }
            await SiteConfig.findOneAndUpdate({}, { $addToSet: { botWhitelist: String(userId).trim() } }, { upsert: true });
        } else if (action === 'remove' && userId) {
            await SiteConfig.findOneAndUpdate({}, { $pull: { botWhitelist: String(userId).trim() } }, { upsert: true });
        } else if (modes && typeof modes === 'object') {
            const { MANAGED_COMMANDS } = require('../bot/access');
            const clean = {};
            for (const cmd of MANAGED_COMMANDS) {
                if (modes[cmd] === 'public' || modes[cmd] === 'whitelist') clean[cmd] = modes[cmd];
            }
            await SiteConfig.findOneAndUpdate({}, { botCommandVisibility: clean, updatedAt: Date.now() }, { upsert: true });
        } else {
            return res.status(400).json({ error: 'Invalid request' });
        }
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

// Public legal pages - only ToS/Privacy body text, never any secrets
router.get('/legal', async (req, res) => {
    try {
        const config = await SiteConfig.findOne();
        res.json({ tos: (config && config.tosContent) || '', privacy: (config && config.privacyContent) || '' });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

// Admin: read current legal drafts
router.get('/config/legal', authenticateAdmin, async (req, res) => {
    try {
        const config = await SiteConfig.findOne();
        res.json({ success: true, tos: (config && config.tosContent) || '', privacy: (config && config.privacyContent) || '' });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

// Admin: save ToS / Privacy content (raw HTML, admin-trusted)
router.post('/config/legal', authenticateAdmin, async (req, res) => {
    const { tos, privacy } = req.body;
    if (typeof tos !== 'string' || typeof privacy !== 'string') {
        return res.status(400).json({ error: 'tos and privacy must be strings' });
    }
    if (tos.length > 50000 || privacy.length > 50000) {
        return res.status(400).json({ error: 'Content too long (max 50,000 characters)' });
    }
    try {
        await SiteConfig.findOneAndUpdate(
            {},
            { tosContent: tos, privacyContent: privacy, updatedAt: Date.now() },
            { upsert: true, new: true }
        );
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

// PROXY / VPN DETECTION - uses free ip-api.com endpoint (no key required)
// Explicit proxies/VPNs hard-block earning. Bare datacenter/relay IPs
// (iCloud Private Relay, carrier middleboxes - common on phones) only warn,
// since punishing those locks out legitimate mobile users.
router.get('/proxy-check', async (req, res) => {
    try {
        // Prefer unspoofable CDN headers over the client-controlled XFF head.
        const ip = (req.headers['cf-connecting-ip'] || req.headers['true-client-ip'] ||
            (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || '').trim();
        if (!ip || ip === '::1' || ip === '127.0.0.1' || ip.startsWith('::ffff:127')) {
            return res.json({ success: true, ip, proxy: false, hosting: false, blocked: false, relay: false });
        }

        const apiRes = await fetch(`http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,proxy,hosting,mobile,country,query`, { signal: AbortSignal.timeout(5000) });
        const data = await apiRes.json();

        if (data.status === 'fail') {
            return res.json({ success: true, ip, proxy: false, hosting: false, blocked: false, relay: false });
        }

        const proxy = !!data.proxy;
        // Hosting IP that is NOT an explicit proxy + looks mobile = likely a
        // phone relay/CGNAT, not a farmed server. Warn, don't block.
        const relay = !proxy && !!data.hosting;
        res.json({
            success: true,
            ip: data.query || ip,
            country: data.country || 'Unknown',
            proxy,
            hosting: !!data.hosting,
            blocked: proxy,
            relay
        });
    } catch (e) {
        console.error('Proxy check error:', e);
        res.json({ success: true, ip: '', proxy: false, hosting: false, blocked: false, relay: false });
    }
});

// Brevo API keep-alive to prevent 90-day expiration
if (process.env.BREVO_API_KEY) {
    const keepBrevoAlive = async () => {
        try {
            await fetch('https://api.brevo.com/v3/account', {
                method: 'GET',
                headers: { 'api-key': process.env.BREVO_API_KEY }
            });
            console.log('Brevo API key keep-alive ping successful.');
        } catch (e) {
            console.error('Brevo API key keep-alive ping failed.');
        }
    };
    keepBrevoAlive(); // Run once on startup
    setInterval(keepBrevoAlive, 24 * 60 * 60 * 1000); // Run every 24 hours
}

// --- Security helpers ---
// Rejects anything that isn't plain text (kills NoSQL operator injection:
// {"$ne": "..."} objects can never reach a query through these forms).
const isPlainStr = (v) => typeof v === 'string';
const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OTP_RESEND_SECONDS = 60;

// Sessions die on password reset: every token carries the user's tokenVersion.
const signToken = (user) => jwt.sign(
    { id: user.id, username: user.username, role: user.role, v: user.tokenVersion ?? 0 },
    JWT_SECRET,
    { expiresIn: '7d' }
);

// Auth Middleware
function authenticateToken(req, res, next) {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (token == null) return res.status(401).json({ error: 'Unauthorized' });

    jwt.verify(token, JWT_SECRET, async (err, userPayload) => {
        if (err) return res.status(403).json({ error: 'Forbidden' });
        try {
            const userFound = await User.findById(userPayload.id);
            if (!userFound || userFound.banned) return res.status(403).json({ error: 'You are banned.' });
            if ((userPayload.v ?? 0) !== (userFound.tokenVersion ?? 0)) {
                return res.status(403).json({ error: 'Session expired. Please log in again.' });
            }
            req.user = { id: userFound.id, username: userFound.username, role: userFound.role };
            next();
        } catch (e) {
            return res.status(500).json({ error: 'Database error' });
        }
    });
}

function authenticateAdmin(req, res, next) {
    authenticateToken(req, res, () => {
        if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
        next();
    });
}

const getOpEmailTemplate = (code, title) => `
<!DOCTYPE html>
<html>
<head>
    <meta charset="utf-8">
</head>
<body style="margin: 0; padding: 0; background-color: #050505; font-family: Arial, sans-serif;">
    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: #050505; padding: 40px 10px;">
        <tr>
            <td align="center">
                <!-- Main Card -->
                <table width="100%" max-width="600" cellpadding="0" cellspacing="0" border="0" style="max-width: 600px; background-color: #111111; border: 1px solid #222222; border-top: 4px solid #ff0000; border-radius: 8px; overflow: hidden;">
                    <tr>
                        <td align="center" style="padding: 40px 20px;">
                            <div style="font-size: 32px; font-weight: 900; letter-spacing: 6px; color: #ffffff; text-transform: uppercase; margin-bottom: 30px;">CAPEVERSE<span style="color: #ff0000;">.</span></div>
                            <h1 style="margin: 0 0 10px 0; font-size: 24px; font-weight: 800; color: #ffffff; text-transform: uppercase; letter-spacing: 2px;">${title}</h1>
                            <p style="margin: 0 0 35px 0; font-size: 14px; color: #888888; line-height: 1.5;">Use the secure verification code below to proceed. Do not share this code with anyone.</p>
                            
                            <!-- Code Box -->
                            <table cellpadding="0" cellspacing="0" border="0" style="margin: 0 auto; background-color: #1a0505; border: 2px solid #ff0000; border-radius: 8px;">
                                <tr>
                                    <td align="center" style="padding: 20px 40px;">
                                        <span style="font-size: 36px; font-weight: 900; color: #ff3333; letter-spacing: 12px; font-family: monospace;">${code}</span>
                                    </td>
                                </tr>
                            </table>
                            
                            <p style="margin: 35px 0 0 0; font-size: 12px; color: #555555; line-height: 1.5;">This code will expire in 15 minutes.<br>If you did not request this, you can safely ignore this email.</p>
                        </td>
                    </tr>
                </table>
            </td>
        </tr>
    </table>
</body>
</html>
`;

// --- AUTHENTICATION ENDPOINTS ---

router.post('/auth/google', async (req, res) => {
    const { credential } = req.body;
    if (!isPlainStr(credential)) return res.status(400).json({ error: 'Invalid Google token' });
    try {
        const ticket = await googleClient.verifyIdToken({
            idToken: credential,
            audience: process.env.GOOGLE_CLIENT_ID,
        });
        const payload = ticket.getPayload();
        const email = payload['email'];
        const googleId = payload['sub'];
        const name = payload['name'];
        if (!isPlainStr(email) || !isPlainStr(googleId)) {
            return res.status(400).json({ error: 'Invalid Google token' });
        }

        let user = await User.findOne({ $or: [{ google_id: googleId }, { email: email }] });

        if (user) {
            if (user.banned) return res.status(403).json({ error: 'Account banned' });
            if (!user.google_id) {
                user.google_id = googleId;
                user.is_verified = true;
                await user.save();
            }
            return res.json({ success: true, token: signToken(user), role: user.role });
        } else {
            // Sanitize to safe charset so generated names can never carry HTML/JS
            let base = String(name || '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 15);
            if (base.length < 2) base = 'user';
            let created = null;
            for (let attempt = 0; attempt < 5 && !created; attempt++) {
                const username = base + Math.floor(Math.random() * 10000);
                try {
                    created = await User.create({ username, email, google_id: googleId, is_verified: true });
                } catch (e) {
                    if (!e || e.code !== 11000) throw e;
                }
            }
            if (!created) return res.status(500).json({ error: 'Could not create account, try again' });
            res.json({ success: true, token: signToken(created), role: created.role });
        }
    } catch (e) {
        res.status(400).json({ error: 'Invalid Google token' });
    }
});

router.post('/auth/send-otp', async (req, res) => {
    const { email } = req.body;
    if (!isPlainStr(email) || !EMAIL_RE.test(email)) return res.status(400).json({ error: 'Valid email required' });

    const code = Math.floor(100000 + Math.random() * 900000).toString();
    const expires = new Date(Date.now() + 15 * 60 * 1000); // 15 mins

    try {
        // Cooldown: one code per email per minute (stops quota-burn spamming)
        const existing = await VerificationCode.findOne({ email });
        if (existing && existing.lastSentAt) {
            const waitMs = OTP_RESEND_SECONDS * 1000 - (Date.now() - new Date(existing.lastSentAt).getTime());
            if (waitMs > 0) {
                return res.status(429).json({ error: `Please wait ${Math.ceil(waitMs / 1000)}s before requesting another code`, retryAfter: Math.ceil(waitMs / 1000) });
            }
        }
        await VerificationCode.findOneAndUpdate(
            { email },
            { code, expires_at: expires, lastSentAt: new Date() },
            { upsert: true, new: true }
        );

        if (!process.env.BREVO_API_KEY) {
            console.log(`[MOCK EMAIL] OTP for ${email} is ${code}`);
            return res.json({ success: true, message: 'Check console for mock OTP' });
        }

        const brevoRes = await fetch('https://api.brevo.com/v3/smtp/email', {
            method: 'POST',
            headers: {
                'accept': 'application/json',
                'api-key': process.env.BREVO_API_KEY,
                'content-type': 'application/json'
            },
            body: JSON.stringify({
                sender: {
                    name: 'Capeverse',
                    email: process.env.SENDER_EMAIL || 'capeverse.noreply@gmail.com'
                },
                to: [{ email: email }],
                subject: 'Capeverse Verification Code',
                htmlContent: getOpEmailTemplate(code, 'Account Verification')
            })
        });

        if (brevoRes.ok) {
            res.json({ success: true, message: 'OTP sent' });
        } else {
            const errData = await brevoRes.json().catch(() => ({}));
            console.error('Brevo Error (OTP):', brevoRes.status, errData);
            res.status(500).json({ error: 'Failed to send email via API' });
        }
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

router.post('/auth/forgot-password', async (req, res) => {
    const { email } = req.body;
    if (!isPlainStr(email) || !EMAIL_RE.test(email)) return res.status(400).json({ error: 'Valid email required' });

    try {
        const user = await User.findOne({ email });
        if (!user) return res.status(400).json({ error: 'No account found with that email' });
        if (!user.password_hash) return res.status(400).json({ error: 'This account uses Google Sign-In' });

        // Same cooldown as the verify flow
        const existing = await VerificationCode.findOne({ email });
        if (existing && existing.lastSentAt) {
            const waitMs = OTP_RESEND_SECONDS * 1000 - (Date.now() - new Date(existing.lastSentAt).getTime());
            if (waitMs > 0) {
                return res.status(429).json({ error: `Please wait ${Math.ceil(waitMs / 1000)}s before requesting another code`, retryAfter: Math.ceil(waitMs / 1000) });
            }
        }

        const code = Math.floor(100000 + Math.random() * 900000).toString();
        const expires = new Date(Date.now() + 15 * 60 * 1000); // 15 mins

        await VerificationCode.findOneAndUpdate(
            { email },
            { code, expires_at: expires, lastSentAt: new Date() },
            { upsert: true, new: true }
        );

        if (!process.env.BREVO_API_KEY) {
            console.log(`[MOCK EMAIL] Reset OTP for ${email} is ${code}`);
            return res.json({ success: true, message: 'Check console for mock OTP' });
        }

        const brevoRes = await fetch('https://api.brevo.com/v3/smtp/email', {
            method: 'POST',
            headers: {
                'accept': 'application/json',
                'api-key': process.env.BREVO_API_KEY,
                'content-type': 'application/json'
            },
            body: JSON.stringify({
                sender: { name: 'Capeverse', email: process.env.SENDER_EMAIL || 'capeverse.noreply@gmail.com' },
                to: [{ email: email }],
                subject: 'Capeverse Password Reset',
                htmlContent: getOpEmailTemplate(code, 'Password Reset')
            })
        });

        if (brevoRes.ok) return res.json({ success: true });
        const forgotErr = await brevoRes.json().catch(() => ({}));
        console.error('Brevo Error (forgot-password):', brevoRes.status, forgotErr);
        res.status(500).json({ error: 'Failed to send email via API' });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

router.post('/auth/reset-password', async (req, res) => {
    const { email, otp, newPassword } = req.body;
    if (![email, otp, newPassword].every(isPlainStr)) return res.status(400).json({ error: 'All fields required' });
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Invalid email address' });
    if (newPassword.length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters' });

    try {
        const row = await VerificationCode.findOne({ email });
        if (!row || row.code !== otp || new Date(row.expires_at) < new Date()) {
            return res.status(400).json({ error: 'Invalid or expired OTP' });
        }

        const hashedPassword = await bcrypt.hash(newPassword, 10);
        // Bump tokenVersion: every existing session dies with the old password
        await User.findOneAndUpdate({ email }, { password_hash: hashedPassword, $inc: { tokenVersion: 1 } });
        await VerificationCode.deleteOne({ email });

        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

router.post('/register', async (req, res) => {
    const { username, email, password, otp } = req.body;
    if (![username, email, password, otp].every(isPlainStr)) return res.status(400).json({ error: 'All fields required' });
    if (!USERNAME_RE.test(username)) return res.status(400).json({ error: 'Username must be 3-20 characters: letters, numbers, underscore' });
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Invalid email address' });
    if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });

    try {
        const row = await VerificationCode.findOne({ email });
        if (!row || row.code !== otp || new Date(row.expires_at) < new Date()) {
            return res.status(400).json({ error: 'Invalid or expired OTP' });
        }

        const existingUser = await User.findOne({ $or: [{ username }, { email }] });
        if (existingUser) return res.status(400).json({ error: 'Username or email already exists' });

        const hashedPassword = await bcrypt.hash(password, 10);
        const user = await User.create({ username, email, password_hash: hashedPassword, is_verified: true });
        await VerificationCode.deleteOne({ email });

        res.status(201).json({ success: true, message: 'User registered', token: signToken(user), role: user.role });
    } catch (e) {
        if (e && e.code === 11000) return res.status(400).json({ error: 'Username or email already exists' });
        res.status(500).json({ error: 'Database error' });
    }
});

router.post('/login', async (req, res) => {
    const { identifier, password } = req.body;
    if (!isPlainStr(identifier) || !isPlainStr(password)) return res.status(400).json({ error: 'Credentials required' });

    try {
        const user = await User.findOne({ $or: [{ username: identifier }, { email: identifier }] });
        if (!user) return res.status(400).json({ error: 'Invalid credentials' });
        if (user.banned) return res.status(403).json({ error: 'Account banned' });
        if (!user.password_hash) return res.status(400).json({ error: 'Please login with Google' });

        const valid = await bcrypt.compare(password, user.password_hash);
        if (!valid) return res.status(400).json({ error: 'Invalid credentials' });

        res.json({ success: true, token: signToken(user), role: user.role });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

router.get('/me', authenticateToken, async (req, res) => {
    try {
        const user = await User.findById(req.user.id).select('id username email balance role');
        if (!user) return res.status(404).json({ error: 'User not found' });
        res.json({ success: true, user: { id: user.id, username: user.username, email: user.email, balance: user.balance, role: user.role } });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

// --- PROFILE SECURITY (EMAIL / PASSWORD) ---

// Change password (requires the current password; no 2FA needed)
router.post('/profile/password', authenticateToken, async (req, res) => {
    const { currentPassword, newPassword } = req.body;
    if (!isPlainStr(currentPassword) || !isPlainStr(newPassword)) return res.status(400).json({ error: 'All fields required' });
    if (newPassword.length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters' });
    if (currentPassword === newPassword) return res.status(400).json({ error: 'New password must be different from the current one' });

    try {
        const user = await User.findById(req.user.id);
        if (!user) return res.status(404).json({ error: 'User not found' });
        if (!user.password_hash) return res.status(400).json({ error: 'This account uses Google Sign-In' });

        const valid = await bcrypt.compare(currentPassword, user.password_hash);
        if (!valid) return res.status(401).json({ error: 'Current password is incorrect' });

        user.password_hash = await bcrypt.hash(newPassword, 10);
        user.tokenVersion = (user.tokenVersion ?? 0) + 1;
        await user.save();

        res.json({ success: true, message: 'Password updated' });
    } catch (e) {
        console.error('Profile password error:', e);
        res.status(500).json({ error: 'Database error' });
    }
});

// Change email (requires the current password; email must be unique)
// Change own username (admin-only feature, exposed in the admin panel).
// Requires current password; must be unique and match username rules.
router.post('/profile/username', authenticateAdmin, async (req, res) => {
    const { password, username } = req.body;
    if (!isPlainStr(password) || !isPlainStr(username)) return res.status(400).json({ error: 'All fields required' });
    if (!USERNAME_RE.test(username)) return res.status(400).json({ error: 'Username must be 3-20 characters: letters, numbers, underscore' });
    try {
        const user = await User.findById(req.user.id);
        if (!user) return res.status(404).json({ error: 'User not found' });
        if (!user.password_hash) return res.status(400).json({ error: 'This account uses Google Sign-In' });
        const valid = await bcrypt.compare(password, user.password_hash);
        if (!valid) return res.status(401).json({ error: 'Password is incorrect' });
        const existing = await User.findOne({ username, _id: { $ne: user._id } });
        if (existing) return res.status(400).json({ error: 'That username is already taken' });
        user.username = username;
        await user.save();
        res.json({ success: true, message: 'Username updated' });
    } catch (e) {
        if (e && e.code === 11000) return res.status(400).json({ error: 'That username is already taken' });
        res.status(500).json({ error: 'Database error' });
    }
});

router.post('/profile/email', authenticateToken, async (req, res) => {
    const { password, email } = req.body;
    if (!isPlainStr(password) || !isPlainStr(email)) return res.status(400).json({ error: 'All fields required' });
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRe.test(email)) return res.status(400).json({ error: 'Invalid email address' });

    try {
        const user = await User.findById(req.user.id);
        if (!user) return res.status(404).json({ error: 'User not found' });
        if (!user.password_hash) return res.status(400).json({ error: 'This account uses Google Sign-In' });

        const valid = await bcrypt.compare(password, user.password_hash);
        if (!valid) return res.status(401).json({ error: 'Password is incorrect' });

        const existing = await User.findOne({ email, _id: { $ne: user._id } });
        if (existing) return res.status(400).json({ error: 'That email is already in use' });

        user.email = email;
        await user.save();

        res.json({ success: true, message: 'Email updated' });
    } catch (e) {
        console.error('Profile email error:', e);
        res.status(500).json({ error: 'Database error' });
    }
});

// Delete own account + all personal data (orders, postbacks, verification codes).
// Confirmed client-side with repeated "are you sure" steps (no password needed,
// so password and Google sign-in users share one flow). Last admin is protected.
router.delete('/account', authenticateToken, async (req, res) => {
    try {
        const user = await User.findById(req.user.id);
        if (!user) return res.status(404).json({ error: 'User not found' });

        if (user.role === 'admin') {
            const adminCount = await User.countDocuments({ role: 'admin' });
            if (adminCount <= 1) return res.status(400).json({ error: 'Cannot delete the last admin account' });
        }

        await Order.deleteMany({ user_id: user._id });
        await Postback.deleteMany({ subId: String(user._id) });
        if (user.email) await VerificationCode.deleteOne({ email: user.email }).catch(() => {});
        await User.deleteOne({ _id: user._id });

        res.json({ success: true, message: 'Account and all associated data deleted' });
    } catch (e) {
        console.error('Account delete error:', e);
        res.status(500).json({ error: 'Database error' });
    }
});

// --- ITEMS (PUBLIC & ADMIN) ---

const slugifyDivider = (s) => String(s || '').trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || ('div-' + Date.now().toString(36));

// Normalize dividers to [{ id, name, itemIds: [] }], self-healing legacy data:
// old string lists and old per-item category names fold in automatically.
async function getDividers() {
    const config = await SiteConfig.findOne();
    let raw = (config && config.dividers) || [];
    if (!Array.isArray(raw)) raw = [];
    let dividers = raw
        .filter(d => d && (typeof d === 'string' || d.name))
        .map(d => typeof d === 'string'
            ? { id: slugifyDivider(d), name: d.trim().slice(0, 40), itemIds: [] }
            : { id: String(d.id || slugifyDivider(d.name)), name: String(d.name || '').slice(0, 40), itemIds: Array.isArray(d.itemIds) ? d.itemIds.map(String) : [] });
    // Fold legacy per-item categories in
    const items = await Item.find({}).select('id category');
    let changed = false;
    for (const item of items) {
        const cat = (item.category || '').trim();
        if (!cat) continue;
        let div = dividers.find(d => d.id === cat || d.name === cat);
        if (!div) {
            div = { id: slugifyDivider(cat), name: cat.slice(0, 40), itemIds: [] };
            dividers.push(div);
            changed = true;
        }
        if (!div.itemIds.includes(item.id)) {
            div.itemIds.push(item.id);
            changed = true;
        }
    }
    // Drop unknown item ids
    const known = new Set(items.map(i => i.id));
    for (const div of dividers) {
        const before = div.itemIds.length;
        div.itemIds = div.itemIds.filter(id => known.has(id));
        if (div.itemIds.length !== before) changed = true;
    }
    if (changed) {
        await SiteConfig.findOneAndUpdate({}, { dividers, updatedAt: Date.now() }, { upsert: true });
    }
    return dividers;
}

router.get('/items', async (req, res) => {
    try {
        const items = await Item.find({}).sort({ sortOrder: 1, name: 1 });
        const dividers = await getDividers();
        res.json({ success: true, items, dividers });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

// Save the whole divider structure at once (from drag-and-drop UI):
// { dividers: [{ id, name, itemIds: [...] }] }
router.post('/admin/dividers/save', authenticateAdmin, async (req, res) => {
    const { dividers } = req.body || {};
    if (!Array.isArray(dividers)) return res.status(400).json({ error: 'Invalid request' });
    try {
        const items = await Item.find({}).select('id');
        const known = new Set(items.map(i => i.id));
        const seen = new Set();
        const clean = [];
        for (const d of dividers) {
            if (!d || typeof d !== 'object') continue;
            let id = slugifyDivider(d.id || d.name);
            if (!id || seen.has(id)) continue;
            seen.add(id);
            clean.push({
                id,
                name: String(d.name || 'Untitled').trim().slice(0, 40),
                itemIds: Array.isArray(d.itemIds) ? d.itemIds.map(String).filter(x => known.has(x)) : []
            });
        }
        await SiteConfig.findOneAndUpdate({}, { dividers: clean, updatedAt: Date.now() }, { upsert: true });
        res.json({ success: true, dividers: clean });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

router.post('/admin/items', authenticateAdmin, async (req, res) => {
    const { id, name, type, cost, image, stock, autoDeliver, codePrefix, redeemInstruction, category } = req.body;
    try {
        const existing = await Item.findOne({ id });
        let sortOrder = existing && Number.isFinite(existing.sortOrder) ? existing.sortOrder : null;
        if (sortOrder === null) {
            const top = await Item.findOne({}).sort({ sortOrder: -1 }).select('sortOrder');
            sortOrder = top && Number.isFinite(top.sortOrder) ? top.sortOrder + 1 : 0;
        }
        const catName = String(category || '').trim().slice(0, 40);
        await Item.findOneAndUpdate({ id }, { name, type, cost, image, stock, autoDeliver: !!autoDeliver, codePrefix: String(codePrefix || '').toUpperCase().slice(0, 8), redeemInstruction: String(redeemInstruction || '').slice(0, 500), category: catName, sortOrder }, { upsert: true });
        // A brand-new category auto-joins the divider list (at the end)
        if (catName) {
            const config = await SiteConfig.findOne();
            const dividers = (config && config.dividers) || [];
            if (!dividers.includes(catName)) {
                await SiteConfig.findOneAndUpdate({}, { dividers: [...dividers, catName], updatedAt: Date.now() }, { upsert: true });
            }
        }
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});



router.delete('/admin/items/:id', authenticateAdmin, async (req, res) => {
    try {
        await Item.deleteOne({ id: req.params.id });
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

router.post('/admin/upload', authenticateAdmin, async (req, res) => {
    let { imageBase64 } = req.body;
    if (!imageBase64) return res.status(400).json({ error: 'No image provided' });
    // Tolerate full data-URIs as well as raw base64
    if (typeof imageBase64 === 'string' && imageBase64.includes(',')) {
        imageBase64 = imageBase64.split(',').pop();
    }

    if (!process.env.IMGBB_API_KEY) {
        return res.status(500).json({ error: 'IMGBB_API_KEY is not configured in Render environment variables.' });
    }

    try {
        const formData = new FormData();
        formData.append('image', imageBase64);

        const imgbbRes = await fetch(`https://api.imgbb.com/1/upload?key=${process.env.IMGBB_API_KEY}`, {
            method: 'POST',
            body: formData
        });

        const data = await imgbbRes.json().catch(() => null);
        if (imgbbRes.ok && data && data.success) {
            return res.json({ success: true, url: data.data.url });
        }
        const reason = (data && data.error && data.error.message) || `ImgBB rejected the upload (HTTP ${imgbbRes.status})`;
        console.error('ImgBB upload failed:', imgbbRes.status, reason);
        res.status(500).json({ error: reason });
    } catch (e) {
        console.error('ImgBB connection error:', e.message);
        res.status(500).json({ error: 'Error connecting to ImgBB' });
    }
});

// --- CASHOUT & HISTORY ENDPOINTS ---

router.post('/cashout', authenticateToken, async (req, res) => {
    const { rewardId } = req.body;
    if (!isPlainStr(rewardId)) return res.status(400).json({ error: 'Invalid item' });

    try {
        const user = await User.findById(req.user.id);
        if (!user) return res.status(404).json({ error: 'User not found' });

        const item = await Item.findOne({ id: rewardId });
        if (!item) return res.status(400).json({ error: 'Invalid item' });

        const isUnlimited = item.stock === -1;
        if (!isUnlimited && item.stock <= 0) return res.status(400).json({ error: 'Out of stock' });

        // Atomic check-and-subtract: concurrent requests can never double-spend.
        const charged = await User.findOneAndUpdate(
            { _id: user._id, balance: { $gte: item.cost } },
            { $inc: { balance: -item.cost } },
            { new: true }
        );
        if (!charged) return res.status(400).json({ error: 'Not enough points' });

        if (!isUnlimited) {
            const claimed = await Item.findOneAndUpdate(
                { id: item.id, stock: { $gt: 0 } },
                { $inc: { stock: -1 } }
            );
            if (!claimed) {
                // Sold out in the meantime: refund the charge.
                await User.findOneAndUpdate({ _id: user._id }, { $inc: { balance: item.cost } });
                return res.status(400).json({ error: 'Out of stock' });
            }
        }

        const timestamp = Date.now();

        const isAutoDeliver = !!item.autoDeliver;
        const prefix = String(item.codePrefix || (isAutoDeliver ? 'GVWY' : 'CAPE')).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || (isAutoDeliver ? 'GVWY' : 'CAPE');

        // Cape codes: PREFIX-A1B2-C3D4-E5F6 (12 hex, 4-4-4). Giveaway codes:
        // PREFIX-XXXXX-XXXXX (10 hex, 5-5) so the two are obviously different.
        // Giveaway code IS the bot token (bot looks up Order.token); cape codes
        // live in redeemCode only so the bot ignores them (admin verifies manually).
        let redeemCode;
        if (isAutoDeliver) {
            const raw = crypto.randomBytes(5).toString('hex').toUpperCase();
            redeemCode = `${prefix}-${raw.slice(0, 5)}-${raw.slice(5, 10)}`;
        } else {
            const raw = crypto.randomBytes(6).toString('hex').toUpperCase();
            redeemCode = `${prefix}-${raw.match(/.{1,4}/g).join('-')}`;
        }

        const instruction = item.redeemInstruction || (isAutoDeliver
            ? 'Open Discord and use /redeem with this code to enter.'
            : 'Join our Discord and open a ticket — paste this code to verify account ownership.');

        // Giveaway codes expire N hours after purchase (admin-tunable) so they
        // can't be stockpiled for sales. Cape codes never expire.
        let expiryHours = 1;
        try {
            const cfg = await SiteConfig.findOne();
            if (cfg && Number.isFinite(cfg.giveawayCodeExpiryHours) && cfg.giveawayCodeExpiryHours > 0) {
                expiryHours = Math.min(cfg.giveawayCodeExpiryHours, 720);
            }
        } catch {}
        const expiresAt = isAutoDeliver ? new Date(Date.now() + expiryHours * 60 * 60 * 1000) : null;

        const order = await Order.create({
            user_id: user._id,
            name: item.name,
            itemId: item.id,
            token: isAutoDeliver ? redeemCode : uuidv4(),
            points: item.cost,
            timestamp,
            redeemed: false,
            redeemCode,
            expiresAt
        });

        const orderRef = String(order._id).slice(-8).toUpperCase();
        res.json({ success: true, orderRef, redeemCode, redeemInstruction: instruction, autoDelivered: isAutoDeliver, expiresAt, expiryHours: isAutoDeliver ? expiryHours : null });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

router.get('/history', authenticateToken, async (req, res) => {
    try {
        const rows = await Order.find({ user_id: req.user.id }).sort({ timestamp: -1 });
        const history = rows.map(r => ({ id: r._id, name: r.name, token: r.token, redeemCode: r.redeemCode || null, points: r.points, timestamp: r.timestamp, redeemed: !!r.redeemed, date: new Date(r.timestamp).toLocaleDateString() }));
        res.json({ success: true, history });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

router.delete('/history/:id', authenticateToken, async (req, res) => {
    try {
        await Order.deleteOne({ _id: req.params.id, user_id: req.user.id });
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

router.delete('/history', authenticateToken, async (req, res) => {
    try {
        await Order.deleteMany({ user_id: req.user.id });
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

// --- ADMIN USERS ENDPOINTS ---

router.get('/admin/users', authenticateAdmin, async (req, res) => {
    try {
        const rows = await User.find({});
        const users = rows.map(r => ({ id: r.id, username: r.username, email: r.email, balance: r.balance, role: r.role, banned: r.banned, created_at: r.created_at }));
        res.json({ success: true, users });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

// --- ADMIN ORDERS ENDPOINTS ---

router.get('/admin/orders', authenticateAdmin, async (req, res) => {
    try {
        const rows = await Order.find({}).sort({ timestamp: -1 }).limit(200);
        const userIds = [...new Set(rows.map(r => r.user_id))];
        const users = await User.find({ _id: { $in: userIds } }).select('_id username');
        const userMap = {};
        users.forEach(u => { userMap[String(u._id)] = u.username; });
        const orders = rows.map(r => ({
            id: r._id,
            username: userMap[String(r.user_id)] || 'Unknown',
            name: r.name,
            points: r.points,
            redeemed: !!r.redeemed,
            redeemCode: r.redeemCode || null,
            date: new Date(r.timestamp).toLocaleDateString()
        }));
        res.json({ success: true, orders });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

router.post('/admin/orders/:id/deliver', authenticateAdmin, async (req, res) => {
    try {
        await Order.findByIdAndUpdate(req.params.id, { redeemed: true, redeemed_by: req.user.username || req.user.email || 'admin' });
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

router.post('/admin/users/:id/points', authenticateAdmin, async (req, res) => {
    const amount = parseFloat(req.body.amount);
    if (!isFinite(amount)) return res.status(400).json({ error: 'Invalid amount' });
    try {
        const user = await User.findByIdAndUpdate(req.params.id, { $inc: { balance: amount } }, { new: true });
        if (!user) return res.status(404).json({ error: 'User not found' });
        res.json({ success: true, newBalance: user.balance });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

router.post('/admin/users/:id/ban', authenticateAdmin, async (req, res) => {
    const { banned } = req.body;
    try {
        await User.findByIdAndUpdate(req.params.id, { banned: banned ? true : false });
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

router.post('/admin/users/:id/role', authenticateAdmin, async (req, res) => {
    const { role } = req.body;
    if (role !== 'admin' && role !== 'user') return res.status(400).json({ error: 'Invalid role' });
    try {
        await User.findByIdAndUpdate(req.params.id, { role });
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

// Sign out EVERYONE (including the admin clicking it): bumps tokenVersion on
// every account so all existing sessions die. Users simply log back in.
router.post('/admin/users/sign-out-all', authenticateAdmin, async (req, res) => {
    try {
        const r = await User.updateMany({}, { $inc: { tokenVersion: 1 } });
        res.json({ success: true, signedOut: r.modifiedCount ?? 0 });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

router.delete('/admin/users/:id', authenticateAdmin, async (req, res) => {
    try {
        if (String(req.params.id) === String(req.user.id)) {
            return res.status(400).json({ error: 'You cannot delete your own admin account' });
        }
        const target = await User.findById(req.params.id);
        if (!target) return res.status(404).json({ error: 'User not found' });
        if (target.role === 'admin') {
            const adminCount = await User.countDocuments({ role: 'admin' });
            if (adminCount <= 1) return res.status(400).json({ error: 'Cannot delete the last admin account' });
        }
        await Order.deleteMany({ user_id: target._id });
        await Postback.deleteMany({ subId: String(target._id) });
        if (target.email) await VerificationCode.deleteOne({ email: target.email }).catch(() => {});
        await User.deleteOne({ _id: target._id });
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: 'Database error' });
    }
});

// Email service status (admin only) — tells the admin panel whether Brevo is
// configured and which sender address is used, so "no email arrives" is diagnosable.
router.get('/config/email', authenticateAdmin, async (req, res) => {
    res.json({
        success: true,
        brevoConfigured: !!process.env.BREVO_API_KEY,
        senderEmail: process.env.SENDER_EMAIL || 'capeverse.noreply@gmail.com'
    });
});

// --- BITCOTASKS + OFFERWALL.ME S2S POSTBACK ---
// Both providers use the same canonical callback fields and signature:
// md5(subId + transId + reward + provider Secret Key)
// The success body must be exactly "ok".
router.all('/postback', parseMultipart, async (req, res) => {
    const params = { ...req.query, ...(req.body || {}) };
    const subId = typeof params.subId === 'string' ? params.subId : '';
    const providerTransId = typeof params.transId === 'string' ? params.transId : '';
    const rewardText = (typeof params.reward === 'string' || typeof params.reward === 'number')
        ? String(params.reward)
        : '';
    const statusText = params.status === undefined ? '' : String(params.status);
    const signature = typeof params.signature === 'string' ? params.signature : '';

    // Log parameter names only. Do not write signatures, full bodies, headers, or secrets to logs.
    console.log('POSTBACK RECEIVED:', { method: req.method, paramNames: Object.keys(params) });

    if (!subId || !mongoose.Types.ObjectId.isValid(subId)) return res.status(400).send('invalid: missing or invalid subId');
    if (!providerTransId || providerTransId.length > 180) return res.status(400).send('invalid: missing or invalid transId');
    if (!/^\d+(?:\.\d+)?$/.test(rewardText)) return res.status(400).send('invalid: missing or invalid reward');
    if (statusText !== '1' && statusText !== '2') return res.status(400).send('invalid: status must be 1 or 2');
    if (!/^[a-f\d]{32}$/i.test(signature)) return res.status(401).send('invalid signature');

    const rewardAmount = Number(rewardText);
    if (!Number.isFinite(rewardAmount) || rewardAmount <= 0) return res.status(400).send('invalid: reward must be positive');
    const status = Number(statusText);

    let secretCandidates;
    try {
        const config = await SiteConfig.findOne().select('postbackSecret offerwallMeSecret').lean();
        secretCandidates = [
            { key: process.env.BITCOTASKS_SECRET || process.env.POSTBACK_SECRET, provider: 'bitcotasks', source: 'env' },
            { key: config?.postbackSecret, provider: 'bitcotasks', source: 'config' },
            { key: config?.offerwallMeSecret, provider: 'offerwallme', source: 'config' }
        ].filter(candidate => typeof candidate.key === 'string' && candidate.key.length > 0);
    } catch (e) {
        console.error('POSTBACK: failed to load provider secrets:', e.message);
        return res.status(500).send('internal error');
    }
    if (!secretCandidates.length) return res.status(500).send('server secret not configured');

    let matchedProvider = null;
    for (const candidate of secretCandidates) {
        if (verifyOfferwallSignature(subId, providerTransId, rewardText, signature, candidate.key)) {
            matchedProvider = candidate.provider;
            break;
        }
    }
    if (!matchedProvider) {
        console.warn('POSTBACK REJECTED: signature mismatch', { subId, providerTransId, status });
        return res.status(401).send('invalid signature');
    }

    // Keep each provider's IDs independent and allow one credit plus one later chargeback.
    const action = status === 2 ? 'chargeback' : 'credit';
    const storedTransId = buildPostbackRecordId(matchedProvider, status, providerTransId);
    const offerName = typeof params.offer_name === 'string' ? params.offer_name.slice(0, 200) : '';

    // Backward compatibility: legacy Bitcotasks rows used the raw transaction ID.
    if (matchedProvider === 'bitcotasks') {
        try {
            const legacyRow = await Postback.exists({ transId: providerTransId, status });
            if (legacyRow) return res.status(200).send('ok');
        } catch (e) {
            console.error('POSTBACK: failed checking legacy transaction:', e.message);
            return res.status(500).send('internal error');
        }
    }

    // Persist the idempotency record and balance change atomically. This avoids losing a
    // credit if the process exits between recording the transaction and updating balance.
    const session = await mongoose.startSession();
    try {
        await session.withTransaction(async () => {
            await Postback.create([{
                transId: storedTransId,
                provider: matchedProvider,
                providerTransId,
                subId,
                reward: rewardAmount,
                offerName,
                status
            }], { session });

            const user = await User.findById(subId).session(session);
            if (!user) {
                const error = new Error('POSTBACK_USER_NOT_FOUND');
                error.code = 'POSTBACK_USER_NOT_FOUND';
                throw error;
            }
            user.balance = status === 2
                ? Math.max(0, Number(user.balance) - rewardAmount)
                : Number(user.balance) + rewardAmount;
            await user.save({ session });
        });

        console.log(`POSTBACK OK: provider=${matchedProvider} action=${action} reward=${rewardAmount} user=${subId} transId=${providerTransId}`);
        return res.status(200).send('ok');
    } catch (e) {
        if (e?.code === 11000) return res.status(200).send('ok'); // idempotent retry
        if (e?.code === 'POSTBACK_USER_NOT_FOUND') return res.status(404).send('invalid: user not found');
        console.error('POSTBACK PROCESSING ERROR:', { code: e?.code, message: e?.message });
        return res.status(500).send('internal error');
    } finally {
        await session.endSession();
    }
});

// Test postback helper (admin-only; used for manual testing). Previously public —
// it credited users without signature checks. Only signed provider callbacks hit /postback.
router.all('/test-postback', authenticateAdmin, async (req, res) => {
    const params = { ...req.query, ...req.body };
    const subId = params.subId || params.user_id || params.uid || params.user;
    const transId = params.transId || Date.now().toString();
    const reward = params.reward || params.payout || 150;
    const status = parseInt(params.status) || 1;

    if (!subId) return res.status(400).send('Missing subId');

    try {
        await Postback.create({ transId, subId, reward: 0, offerName: 'test-lock', status });
    } catch (err) {
        if (err && err.code === 11000) return res.status(200).send('ok');
        return res.status(500).send('Error');
    }

    try {
        const user = await User.findById(subId);
        if (!user) {
            await Postback.deleteOne({ transId }).catch(() => {});
            return res.status(404).send('User not found');
        }

        const rewardAmount = parseFloat(reward) || 150;
        if (status === 2) {
            user.balance = Math.max(0, user.balance - rewardAmount);
        } else {
            user.balance += rewardAmount;
        }
        await user.save();

        await Postback.updateOne({ transId }, { reward: rewardAmount });
        res.status(200).send('ok');
    } catch (e) {
        await Postback.deleteOne({ transId }).catch(() => {});
        console.error('DATABASE ERROR (Test-Postback):', e);
        res.status(500).send('Error');
    }
});

router.get('/check-status', (req, res) => {
    const { user_id } = req.query;
    if (!user_id) return res.status(400).json({ error: 'Missing user_id' });
    res.json({ success: true });
});

module.exports = router;
