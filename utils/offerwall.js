const crypto = require('crypto');

function parseOfferwallUrl(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    const raw = value.trim();
    if (/(\[[^\]]*\]|YOUR_|API_?KEY|OFFERWALL_ID|\{uid\}|\{user_id\}|example|demo)/i.test(raw)) return null;

    try {
        const parsed = new URL(raw);
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) return null;
        const match = parsed.pathname.match(/^\/offerwall\/([A-Za-z0-9_-]{8,64})\/?$/);
        if (!match) return null;
        return { origin: parsed.origin, key: match[1] };
    } catch (_) {
        return null;
    }
}

function normalizeOfferwallProvider(value) {
    if (typeof value !== 'string') return null;
    const provider = value.trim().toLowerCase();
    return provider === 'bitcotasks' || provider === 'offerwallme' ? provider : null;
}

function verifyOfferwallSignature(subId, transId, rewardText, signature, secret) {
    if (typeof signature !== 'string' || !/^[a-f\d]{32}$/i.test(signature)) return false;
    if (typeof secret !== 'string' || !secret.length) return false;

    const expected = crypto.createHash('md5')
        .update(`${subId}${transId}${rewardText}${secret}`)
        .digest();
    const received = Buffer.from(signature, 'hex');
    return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}

function buildPostbackRecordId(provider, status, providerTransId) {
    const action = Number(status) === 2 ? 'chargeback' : 'credit';
    return `${provider}:${action}:${providerTransId}`;
}

module.exports = {
    parseOfferwallUrl,
    normalizeOfferwallProvider,
    verifyOfferwallSignature,
    buildPostbackRecordId
};
