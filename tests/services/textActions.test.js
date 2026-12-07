const { splitIntoParts, correctLong, writeReport, reportView, versionsOf } = require('../../src/services/textActions');
const pricing = require('../../src/config/pricing');

const sentence = i => `Phrase numéro ${i} de la réunion, avec un peu de contenu pour faire du volume. `;
const longText = n => Array.from({ length: n }, (_, i) => sentence(i)).join('');

describe('splitIntoParts', () => {
    it('keeps a short text whole and cuts a long one at sentence ends, losing nothing', () => {
        expect(splitIntoParts('Bonjour. Au revoir.')).toEqual(['Bonjour. Au revoir.']);
        const t = longText(400);
        const parts = splitIntoParts(t, 2000);
        expect(parts.length).toBeGreaterThan(5);
        parts.forEach(p => { expect(p.length).toBeLessThanOrEqual(2000); expect(p.endsWith('.')).toBe(true); });
        expect(parts.join(' ').replace(/\s+/g, ' ')).toBe(t.trim().replace(/\s+/g, ' '));
    });
    it('hard-cuts a sentence longer than the limit', () => {
        const parts = splitIntoParts('a'.repeat(5000), 2000);
        expect(parts.map(p => p.length)).toEqual([2000, 2000, 1000]);
    });
});

describe('correctLong', () => {
    const echo = { completeText: jest.fn(async (_s, user) => ({ success: true, text: user.split('"""')[1].trim() })) };

    it('corrects every part and reports a complete text', async () => {
        const progress = [];
        const r = await correctLong(echo, longText(300), { maxChars: 3000, onProgress: (d, n) => progress.push([d, n]) });
        expect(r).toMatchObject({ success: true, complete: true });
        expect(r.partsDone).toBe(r.parts);
        expect(r.parts).toBeGreaterThan(3);
        expect(progress[progress.length - 1]).toEqual([r.parts, r.parts]);
    });

    it('never passes a cut or shrunken part off as complete', async () => {
        let call = 0;
        const flaky = { completeText: jest.fn(async (_s, user) => {
            call++;
            const part = user.split('"""')[1].trim();
            if (call >= 2) return { success: true, text: part.slice(0, 50), truncated: false }; // part 2 comes back far too short, twice
            return { success: true, text: part };
        }) };
        const r = await correctLong(flaky, longText(300), { maxChars: 3000 });
        expect(r.success).toBe(true);
        expect(r.complete).toBe(false);
        expect(r.partsDone).toBe(1);
        expect(r.parts).toBeGreaterThan(1);
        // rien n'est perdu : la suite non corrigée est gardée, et l'endroit où elle commence est connu
        const src = longText(300);
        expect(r.text.replace(/\s/g, '')).toBe(src.replace(/\s/g, ''));
        expect(r.correctedChars).toBeGreaterThan(0);
        expect(r.correctedChars).toBeLessThan(r.text.length);
    });

    it('splits without losing a single character, and cuts endless sentences at a space', () => {
        const { splitIntoParts } = require('../../src/services/textActions');
        const t = `Oui. ...Puis on part ! « Bien » dit-il ? Encore\nligne. ${'mot '.repeat(60)}`;
        const parts = splitIntoParts(t, 30);
        expect(parts.join('').replace(/\s/g, '')).toBe(t.replace(/\s/g, ''));
        expect(parts.every(p => p.length <= 30)).toBe(true);
        expect(parts.filter(p => p.startsWith('mot')).every(p => /^(mot ?)+$/.test(p))).toBe(true);
    });

    it('says whether a corrected version is complete, old truncated ones included', () => {
        const { correctedStatus } = require('../../src/services/textActions');
        const text = 'a'.repeat(1000);
        expect(correctedStatus({ transcription: text })).toBeNull();
        expect(correctedStatus({ transcription: text, corrected_transcription: 'b'.repeat(950) })).toMatchObject({ complete: true, legacy: true });
        expect(correctedStatus({ transcription: text, corrected_transcription: 'b'.repeat(380) })).toMatchObject({ complete: false, legacy: true, percent: 38 });
        const cs = correctedStatus({ transcription: text, corrected_transcription: 'b'.repeat(1000), corrected_meta: JSON.stringify({ complete: false, correctedChars: 400, partsDone: 1, parts: 3 }) });
        expect(cs).toMatchObject({ complete: false, legacy: false, correctedChars: 400, partsDone: 1, parts: 3 });
    });

    it('retries a truncated part once before giving up', async () => {
        let call = 0;
        const once = { completeText: jest.fn(async (_s, user) => {
            call++;
            const part = user.split('"""')[1].trim();
            return call === 1 ? { success: true, text: part, truncated: true } : { success: true, text: part };
        }) };
        const r = await correctLong(once, 'Une seule phrase courte.');
        expect(r).toMatchObject({ success: true, complete: true, parts: 1 });
        expect(once.completeText).toHaveBeenCalledTimes(2);
    });

    it('fails cleanly when nothing could be corrected', async () => {
        const down = { completeText: jest.fn(async () => ({ success: false, error: 'Rate limit' })) };
        expect(await correctLong(down, 'Texte.')).toEqual({ success: false, error: 'Rate limit' });
    });
});

describe('writeReport', () => {
    it('refuses to keep a cut report', async () => {
        const cut = { completeText: async () => ({ success: true, text: '## En bref\nLa…', truncated: true }) };
        const r = await writeReport(cut, 'texte', 'fr');
        expect(r.success).toBe(false);
        expect(r.error).toMatch(/coupé/);
    });
    it('asks for the French sections for a French recording', async () => {
        const svc = { completeText: jest.fn(async () => ({ success: true, text: '## En bref\nOk.' })) };
        await writeReport(svc, 'Bonjour à tous', 'fr');
        expect(svc.completeText.mock.calls[0][1]).toMatch(/## En bref[\s\S]*## Points clés[\s\S]*## Décisions[\s\S]*## Actions[\s\S]*## Détail par sujet/);
    });
});

describe('reportView (display rule for existing content, no database writes)', () => {
    it('prefers the new report, then the organized text with an older synthesis folded below, then a synthesis', () => {
        expect(reportView({ report: 'R', report_meta: '{"provider":"anthropic"}', organized_content: 'O' })).toMatchObject({ markdown: 'R', kind: 'report', meta: { provider: 'anthropic' } });
        expect(reportView({ organized_content: 'O', synthesis: 'S' })).toEqual({ markdown: 'O', kind: 'organized', meta: null, older: 'S' });
        expect(reportView({ synthesis: 'S' })).toMatchObject({ markdown: 'S', kind: 'synthesis' });
    });
    it('treats long old summaries as syntheses, ignores short ones and the fake organized text', () => {
        expect(reportView({ summary: 'x'.repeat(800) })).toMatchObject({ kind: 'synthesis' });
        expect(reportView({ summary: 'Deux phrases.' })).toBeNull();
        expect(reportView({ organized_content: 'Le texte…\nOrganisation automatique non disponible' })).toBeNull();
    });
});

describe('versionsOf', () => {
    it('lists only the versions that exist', () => {
        expect(versionsOf({ transcription: 't' })).toEqual(['transcription']);
        expect(versionsOf({ transcription: 't', corrected_transcription: 'c', diarization: '{"turns":[{"speaker":"A"}]}' })).toEqual(['transcription', 'corrigee', 'locuteur']);
        expect(versionsOf({ transcription: 't', diarization: 'pas du json' })).toEqual(['transcription']);
    });
});

describe('pricing', () => {
    it('prices transcription per minute from the dated table and says so when it cannot', () => {
        expect(pricing.transcriptionCost(60, 'gpt-transcribe')).toBe(0.27);
        expect(pricing.transcriptionCost(56, 'gpt-4o-transcribe-diarize')).toBe(0.34);
        expect(pricing.transcriptionCost(60, 'modele-inconnu')).toBeNull();
        expect(pricing.formatCost(0.27)).toBe('≈ 0,27 $');
        expect(pricing.formatCost(0.004)).toBe('moins de 0,01 $');
        expect(pricing.formatCost(null)).toBeNull();
    });
    it('gives sane orders of magnitude for text actions on an hour of speech (~55 000 characters)', () => {
        const claudeReport = pricing.reportCost(55000, 'anthropic');
        const claudeCorr = pricing.correctionCost(55000, 'anthropic');
        expect(claudeReport).toBeGreaterThan(0.05); expect(claudeReport).toBeLessThan(0.3);
        expect(claudeCorr).toBeGreaterThan(0.2); expect(claudeCorr).toBeLessThan(1.5);
        expect(pricing.diarizationCost(56, 'openai')).toBeGreaterThan(0.34);
    });
});
