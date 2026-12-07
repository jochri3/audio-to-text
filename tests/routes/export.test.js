jest.mock('../../src/models/database', () => ({}));
const { build, textOf } = require('../../src/routes/export');

const t = {
    original_filename: 'Point projet.mp4', created_at: '2026-12-04 09:48:00', duration: 3360, engine: 'api',
    transcription: 'Texte nettoyé.', raw_transcription: 'texte brut', corrected_transcription: 'Texte corrigé.',
    organized_content: '## En bref\nMise en ligne le 15 janvier.',
    diarization: JSON.stringify({ turns: [{ speaker: 'A', start: 5, text: 'Bonjour.' }, { speaker: 'B', start: 65, text: 'Salut.' }], speakerNames: { A: 'Claire' } }),
};

describe('export', () => {
    it('exports the text as displayed, never the organized text in its place', () => {
        const out = build(t, { content: 'text', version: 'corrigee', format: 'md' });
        expect(out).toMatch(/^# Point projet/);
        expect(out).toContain('## Transcription corrigée');
        expect(out).toContain('Texte corrigé.');
        expect(out).not.toContain('15 janvier');
    });
    it('can export the report, or both, with French headings', () => {
        expect(build(t, { content: 'report', version: 'transcription', format: 'md' })).toContain('## Compte rendu');
        const both = build(t, { content: 'both', version: 'transcription', format: 'txt' });
        expect(both).toContain('COMPTE RENDU');
        expect(both).toContain('TRANSCRIPTION');
        expect(both).toContain('Texte nettoyé.');
        expect(both).not.toMatch(/^## /m);
    });
    it('writes the speaker view with times and names', () => {
        expect(textOf(t, 'locuteur')).toBe('[0:05] Claire : Bonjour.\n\n[1:05] Locuteur B : Salut.');
    });
    it('falls back to the text when there is no report', () => {
        const out = build({ ...t, organized_content: null }, { content: 'report', version: 'transcription', format: 'txt' });
        expect(out).toContain('Texte nettoyé.');
    });
    it('never exports an incomplete corrected version as if it were complete', () => {
        const partial = { ...t, corrected_transcription: 'Début corrigé. fin brute', corrected_meta: JSON.stringify({ complete: false, correctedChars: 15, partsDone: 1, parts: 2 }) };
        const out = build(partial, { content: 'text', version: 'corrigee', format: 'md' });
        expect(out).toContain('## Transcription corrigée (incomplète)');
        expect(out).toContain('Début corrigé.\n\n[Suite non corrigée : transcription d’origine]\n\nfin brute');
        const legacy = build({ ...t, transcription: 'x'.repeat(100), corrected_transcription: 'court' }, { content: 'text', version: 'corrigee', format: 'txt' });
        expect(legacy).toContain('(INCOMPLÈTE)');
        expect(legacy).toContain('[Fin de la version corrigée');
    });
    it('labels the version actually exported', () => {
        const out = build({ ...t, corrected_transcription: null }, { content: 'text', version: 'corrigee', format: 'md' });
        expect(out).toContain('## Transcription\n');
        expect(out).not.toContain('corrigée');
    });
});
