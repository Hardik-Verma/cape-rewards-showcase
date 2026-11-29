const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {
    parseOfferwallUrl,
    normalizeOfferwallProvider,
    verifyOfferwallSignature,
    buildPostbackRecordId
} = require('../utils/offerwall');

test('validates provider offerwall URLs and extracts only the API key', () => {
    assert.deepEqual(
        parseOfferwallUrl('https://new.offerwall.info/offerwall/Abc_123-KEY/'),
        { origin: 'https://new.offerwall.info', key: 'Abc_123-KEY' }
    );
    assert.deepEqual(
        parseOfferwallUrl('https://bitcotasks.com/offerwall/Abc_123-KEY'),
        { origin: 'https://bitcotasks.com', key: 'Abc_123-KEY' }
    );
});

test('rejects placeholder, insecure, malformed, or parameterized offerwall URLs', () => {
    for (const value of [
        '',
        'http://bitcotasks.com/offerwall/Abc_123-KEY',
        'https://bitcotasks.com/offerwall/YOUR_API_KEY/',
        'https://bitcotasks.com/offerwall/short',
        'https://bitcotasks.com/offerwall/Abc_123-KEY/extra',
        'https://bitcotasks.com/offerwall/Abc_123-KEY/?user=1',
        'not a URL'
    ]) {
        assert.equal(parseOfferwallUrl(value), null, `expected invalid URL: ${value}`);
    }
});

test('accepts only configured provider identifiers', () => {
    assert.equal(normalizeOfferwallProvider('Bitcotasks'), 'bitcotasks');
    assert.equal(normalizeOfferwallProvider(' offerwallme '), 'offerwallme');
    assert.equal(normalizeOfferwallProvider('other'), null);
});

test('verifies the documented MD5 postback signature and rejects tampering', () => {
    const subId = '507f1f77bcf86cd799439011';
    const transId = 'txn-12345';
    const reward = '1.25';
    const secret = 'test-secret-key';
    const signature = crypto.createHash('md5').update(`${subId}${transId}${reward}${secret}`).digest('hex');

    assert.equal(verifyOfferwallSignature(subId, transId, reward, signature, secret), true);
    assert.equal(verifyOfferwallSignature(subId, transId, '1.26', signature, secret), false);
    assert.equal(verifyOfferwallSignature(subId, transId, reward, signature, 'wrong-secret'), false);
    assert.equal(verifyOfferwallSignature(subId, transId, reward, 'not-a-signature', secret), false);
});

test('postback idempotency keys distinguish provider and chargeback from credit', () => {
    assert.equal(buildPostbackRecordId('bitcotasks', 1, 'same-id'), 'bitcotasks:credit:same-id');
    assert.equal(buildPostbackRecordId('offerwallme', 1, 'same-id'), 'offerwallme:credit:same-id');
    assert.equal(buildPostbackRecordId('bitcotasks', 2, 'same-id'), 'bitcotasks:chargeback:same-id');
    assert.equal(buildPostbackRecordId('bitcotasks', 1, 'same-id'), buildPostbackRecordId('bitcotasks', 1, 'same-id'));
});
