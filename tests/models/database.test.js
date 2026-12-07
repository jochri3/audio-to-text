/**
 * Base des transcriptions : les tests travaillent sur une base en mémoire, jamais sur data/transcriptions.db.
 */
const database = require('../../src/models/database');

describe('Database', () => {
    beforeAll(() => database.ready);

    it('les tests n’ouvrent jamais la vraie base', () => {
        expect(database.dbPath).toBe(':memory:');
    });

    it('enregistre et relit une transcription', async () => {
        expect(database.dbPath).toBe(':memory:');                 // garde-fou avant toute écriture
        const { id } = await database.insertTranscription({
            filename: 'a.m4a', original_filename: 'Réunion ABC.m4a', file_path: '/tmp/a.m4a', file_size: 10, duration: 5, status: 'pending',
        });
        await database.updateTranscription(id, { status: 'completed', transcription: 'Bonjour.' });
        const t = await database.getTranscriptionById(id);
        expect(t).toMatchObject({ original_filename: 'Réunion ABC.m4a', status: 'completed', transcription: 'Bonjour.' });
        expect((await database.listTranscriptions()).map(r => r.id)).toContain(id);
    });
});
