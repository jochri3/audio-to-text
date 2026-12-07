/**
 * Upload file names arrive from multer/busboy decoded as latin1: a macOS "Réunion" (NFD: e + U+0301, bytes CC 81)
 * became "Re" + "Ì" + U+0081 — displayed as "Reì union". Re-decode as UTF-8 when that is what the bytes are, then
 * normalise to NFC. Safe to run twice: a correctly stored name is not valid UTF-8 when read as latin1 bytes, so it
 * is left untouched.
 */
function decodeUploadName(name) {
    if (typeof name !== 'string' || !name) return name;
    let out = name;
    const hasHigh = /[\u0080-ÿ]/.test(name);
    const onlyLatin1 = !/[^\u0000-ÿ]/.test(name);
    if (hasHigh && onlyLatin1) {
        const candidate = Buffer.from(name, 'latin1').toString('utf8');
        if (!candidate.includes('�')) out = candidate;
    }
    return out.normalize('NFC');
}

module.exports = { decodeUploadName };
