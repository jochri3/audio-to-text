const { fmtDuration, fmtClock, fmtElapsed, parseDbTimestamp, engineLabel } = require('../../src/utils/format');
const { decodeUploadName } = require('../../src/utils/filenames');
const { createQueue } = require('../../src/utils/taskQueue');

describe('format', () => {
    it('formats audio durations the way the tables show them', () => {
        expect(fmtDuration(2700)).toBe('45 min');
        expect(fmtDuration(5160)).toBe('1 h 26');
        expect(fmtDuration(9240)).toBe('2 h 34');
        expect(fmtDuration(20)).toBe('20 s');
        expect(fmtDuration(null)).toBe('—');
    });

    it('formats clocks and elapsed times', () => {
        expect(fmtClock(436)).toBe('7:16');
        expect(fmtClock(3723)).toBe('1:02:03');
        expect(fmtElapsed(436)).toBe('7 min 16');
        expect(fmtElapsed(45)).toBe('45 s');
        expect(fmtElapsed(3723)).toBe('1 h 02');
    });

    it('reads SQLite timestamps as UTC, not local time', () => {
        expect(parseDbTimestamp('2026-11-12 14:12:11').toISOString()).toBe('2026-11-12T14:12:11.000Z');
        expect(parseDbTimestamp('2026-11-12T14:12:11Z').toISOString()).toBe('2026-11-12T14:12:11.000Z');
    });

    it('labels engines', () => {
        expect(engineLabel('local', 'large-v3-turbo')).toBe('local large-v3-turbo');
        expect(engineLabel('api', 'gpt-transcribe')).toBe('OpenAI gpt-transcribe');
        expect(engineLabel(null)).toBe('—');
    });
});

describe('decodeUploadName', () => {
    const mojibake = Buffer.from('Réunion ABC 1.m4a', 'utf8').toString('latin1'); // what multer hands us for a macOS file

    it('repairs a latin1-decoded UTF-8 name and normalises it to NFC', () => {
        expect(mojibake).not.toBe('Réunion ABC 1.m4a');
        expect(decodeUploadName(mojibake)).toBe('Réunion ABC 1.m4a');
    });

    it('is idempotent and leaves correct names alone', () => {
        const fixed = decodeUploadName(mojibake);
        expect(decodeUploadName(fixed)).toBe(fixed);
        expect(decodeUploadName('Réunion équipe – août.m4a')).toBe('Réunion équipe – août.m4a');
        expect(decodeUploadName('plain-ascii_file.mp3')).toBe('plain-ascii_file.mp3');
        expect(decodeUploadName('日本語.wav')).toBe('日本語.wav');
        expect(decodeUploadName('')).toBe('');
    });
});

describe('taskQueue', () => {
    const tick = () => new Promise(r => setImmediate(r));

    it('never runs more workers than the limit and keeps FIFO order', async () => {
        const started = []; const release = [];
        let peak = 0;
        const q = createQueue({
            limit: () => 2,
            worker: item => new Promise(res => { started.push(item); peak = Math.max(peak, q.running); release.push(res); }),
        });
        ['a', 'b', 'c', 'd'].forEach(x => q.push(x));
        await tick(); await tick();
        expect(started).toEqual(['a', 'b']);
        expect(q.size).toBe(2);
        release.shift()(); await tick(); await tick();
        expect(started).toEqual(['a', 'b', 'c']);
        release.forEach(r => r()); await tick(); await tick();
        release.forEach(r => r()); await tick(); await tick();
        expect(started).toEqual(['a', 'b', 'c', 'd']);
        expect(peak).toBeLessThanOrEqual(2);
    });

    it('keeps going after a worker failure and re-reads a changing limit', async () => {
        let max = 1; const seen = []; const errors = [];
        const q = createQueue({ limit: async () => max, worker: async x => { seen.push(x); if (x === 1) throw new Error('boom'); }, onError: e => errors.push(e.message) });
        q.push(1); q.push(2); q.push(3);
        for (let i = 0; i < 10; i++) await tick();
        expect(seen).toEqual([1, 2, 3]);
        expect(errors).toEqual(['boom']);
        max = 3;
        expect(q.running).toBe(0);
    });
});
