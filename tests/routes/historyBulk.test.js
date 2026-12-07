/**
 * Historique : archiver plusieurs transcriptions, et les supprimer avec leurs copies audio (confirmation « delete »).
 * Règles vérifiées : rien n'est effacé sans « delete » ; seule la copie gardée dans le dossier des envois est effacée,
 * jamais un fichier ailleurs ni une copie utilisée par une autre transcription ; un travail en cours est refusé ;
 * un échec d'effacement garde la ligne et est signalé. Base simulée, dossier des envois temporaire.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');

const mockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uploads-'));
const mockOutside = fs.mkdtempSync(path.join(os.tmpdir(), 'origine-'));
const mockRows = {};
jest.mock('../../src/utils/filePaths', () => ({ ...jest.requireActual('../../src/utils/filePaths'), UPLOADS_DIR: mockDir }));
jest.mock('../../src/models/database', () => ({
    getTranscriptionById: jest.fn(async id => mockRows[id] || null),
    deleteTranscription: jest.fn(async id => { delete mockRows[id]; return { changes: 1 }; }),
    countOtherUsers: jest.fn(async (id, name) => Object.values(mockRows).filter(r => String(r.id) !== String(id) && r.file_path && require('path').basename(r.file_path) === name).length),
    setArchived: jest.fn(async ids => ids.length),
    countTranscriptions: jest.fn(async () => Object.keys(mockRows).length),
}));

const database = require('../../src/models/database');
const jobRegistry = require('../../src/services/jobRegistry');
const aiActions = require('../../src/services/aiActions');
const app = express();
app.use(express.json());
app.use('/api/history', require('../../src/routes/history'));

const file = (dir, name, bytes = 1000) => { const p = path.join(dir, name); fs.writeFileSync(p, Buffer.alloc(bytes)); return p; };
const add = (id, extra) => { mockRows[id] = { id, original_filename: `f${id}.m4a`, status: 'completed', ...extra }; };

beforeEach(() => {
    Object.keys(mockRows).forEach(k => delete mockRows[k]);
    jest.clearAllMocks();
});
afterAll(() => { fs.rmSync(mockDir, { recursive: true, force: true }); fs.rmSync(mockOutside, { recursive: true, force: true }); });

describe('POST /api/history/delete', () => {
    test('sans « delete » tapé : refus, rien n’est effacé', async () => {
        add(1, { file_path: file(mockDir, 'a.m4a') });
        for (const body of [{ ids: [1] }, { ids: [1], confirm: 'DELETE ' }, { ids: [1], confirm: true }]) {
            const r = await request(app).post('/api/history/delete').send(body);
            expect(r.status).toBe(400);
        }
        expect(database.deleteTranscription).not.toHaveBeenCalled();
        expect(fs.existsSync(mockRows[1].file_path)).toBe(true);
    });

    test('efface les lignes et leurs copies audio, et dit la place libérée', async () => {
        add(1, { file_path: file(mockDir, 'b.m4a', 3000) });
        add(2, { file_path: file(mockDir, 'c.mp3', 2000) });
        const paths = [mockRows[1].file_path, mockRows[2].file_path];
        const r = await request(app).post('/api/history/delete').send({ ids: [1, '2'], confirm: 'delete' });
        expect(r.status).toBe(200);
        expect(r.body).toMatchObject({ success: true, deleted: [1, 2], failed: [], freedBytes: 5000, total: 0 });
        paths.forEach(p => expect(fs.existsSync(p)).toBe(false));
    });

    test('un fichier hors du dossier des envois (fichier d’origine) n’est jamais effacé', async () => {
        const origin = file(mockOutside, 'reunion.m4a');
        add(1, { file_path: origin });
        add(2, { file_path: path.join(mockDir, '..', path.basename(mockOutside), 'reunion.m4a') });   // « ../ » ne trompe pas
        const r = await request(app).post('/api/history/delete').send({ ids: [1, 2], confirm: 'delete' });
        expect(r.body).toMatchObject({ deleted: [1, 2], freedBytes: 0 });
        expect(fs.existsSync(origin)).toBe(true);
    });

    test('une copie utilisée par une autre transcription est gardée', async () => {
        const shared = file(mockDir, 'partagee.m4a');
        add(1, { file_path: shared });
        add(2, { file_path: shared });
        const r = await request(app).post('/api/history/delete').send({ ids: [1], confirm: 'delete' });
        expect(r.body).toMatchObject({ deleted: [1], freedBytes: 0 });
        expect(fs.existsSync(shared)).toBe(true);
        expect(mockRows[2]).toBeDefined();
    });

    test('copie déjà absente : la ligne est effacée quand même', async () => {
        add(1, { file_path: path.join(mockDir, 'disparue.m4a') });
        const r = await request(app).post('/api/history/delete').send({ ids: [1], confirm: 'delete' });
        expect(r.body).toMatchObject({ success: true, deleted: [1], freedBytes: 0 });
    });

    test('travail en cours (transcription, file d’attente, action IA) : refusé, ligne et fichier gardés', async () => {
        add(1, { status: 'transcribing', file_path: file(mockDir, 'd1.m4a') });
        add(2, { file_path: file(mockDir, 'd2.m4a') });
        add(3, { file_path: file(mockDir, 'd3.m4a') });
        add(4, { file_path: file(mockDir, 'd4.m4a') });
        jobRegistry.add('2', { file: 'f2.m4a' });               // en file d'attente
        aiActions.start('3', 'report', {});
        try {
            const r = await request(app).post('/api/history/delete').send({ ids: [1, 2, 3, 4], confirm: 'delete' });
            expect(r.body.success).toBe(false);
            expect(r.body.deleted).toEqual([4]);
            expect(r.body.failed.map(f => f.id)).toEqual([1, 2, 3]);
            expect(r.body.failed[0]).toMatchObject({ name: 'f1.m4a', error: expect.stringMatching(/en cours/) });
            [1, 2, 3].forEach(id => { expect(mockRows[id]).toBeDefined(); expect(fs.existsSync(mockRows[id].file_path)).toBe(true); });
        } finally { jobRegistry.remove('2'); aiActions.finish('3', 'report'); }
    });

    test('effacement du fichier impossible : la ligne reste et l’échec est signalé', async () => {
        const dir = path.join(mockDir, 'pas-un-fichier.m4a'); fs.mkdirSync(dir);   // unlink échoue (pas ENOENT)
        add(1, { file_path: dir });
        const r = await request(app).post('/api/history/delete').send({ ids: [1], confirm: 'delete' });
        expect(r.body).toMatchObject({ success: false, deleted: [], failed: [{ id: 1, error: expect.stringMatching(/copie audio/) }] });
        expect(mockRows[1]).toBeDefined();
    });

    test('ids invalides, vides ou trop nombreux : refus, rien n’est tronqué', async () => {
        add(12, { file_path: file(mockDir, 'g.m4a') });
        let r = await request(app).post('/api/history/delete').send({ ids: ['x', -1, '12abc', '12.5', 1.5], confirm: 'delete' });
        expect(r.status).toBe(400);
        expect(mockRows[12]).toBeDefined();
        r = await request(app).post('/api/history/delete').send({ ids: Array.from({ length: 501 }, (_, i) => i + 1), confirm: 'delete' });
        expect(r.status).toBe(400);
        expect(r.body.error).toMatch(/500/);
        expect(database.deleteTranscription).not.toHaveBeenCalled();
    });

    test('copie audio en cours de réduction après la transcription : refusé', async () => {
        add(1, { file_path: file(mockDir, 'video.mp4') });
        jobRegistry.setCompacting(1, true);
        try {
            const r = await request(app).post('/api/history/delete').send({ ids: [1], confirm: 'delete' });
            expect(r.body.failed.map(f => f.id)).toEqual([1]);
            expect(fs.existsSync(mockRows[1].file_path)).toBe(true);
        } finally { jobRegistry.setCompacting(1, false); }
    });

    test('erreur de base au milieu du lot : échec signalé pour cette ligne, les autres continuent', async () => {
        add(1, { file_path: file(mockDir, 'h1.m4a') });
        add(2, { file_path: file(mockDir, 'h2.m4a') });
        database.getTranscriptionById.mockImplementationOnce(async () => { throw new Error('SQLITE_BUSY'); });
        const r = await request(app).post('/api/history/delete').send({ ids: [1, 2], confirm: 'delete' });
        expect(r.status).toBe(200);
        expect(r.body).toMatchObject({ deleted: [2], failed: [{ id: 1 }] });
        expect(mockRows[1]).toBeDefined();
    });
});

describe('DELETE /api/history/:id (fiche, confirmation simple)', () => {
    test('efface la ligne et la copie', async () => {
        add(5, { file_path: file(mockDir, 'e.m4a') });
        const p = mockRows[5].file_path;
        const r = await request(app).delete('/api/history/5');
        expect(r.status).toBe(200);
        expect(fs.existsSync(p)).toBe(false);
    });
    test('en cours : 409, rien n’est effacé', async () => {
        add(6, { status: 'pending', file_path: file(mockDir, 'f.m4a') });
        const r = await request(app).delete('/api/history/6');
        expect(r.status).toBe(409);
        expect(fs.existsSync(mockRows[6].file_path)).toBe(true);
    });
});

describe('POST /api/history/archive', () => {
    test('archive puis désarchive', async () => {
        add(1, {}); add(2, {});
        let r = await request(app).post('/api/history/archive').send({ ids: [1, 2] });
        expect(r.body).toMatchObject({ success: true, changed: 2 });
        expect(database.setArchived).toHaveBeenLastCalledWith([1, 2], true);
        r = await request(app).post('/api/history/archive').send({ ids: [2], archived: false });
        expect(database.setArchived).toHaveBeenLastCalledWith([2], false);
    });
    test('une transcription en cours n’est pas archivée', async () => {
        add(1, { status: 'transcribing' }); add(2, {});
        let r = await request(app).post('/api/history/archive').send({ ids: [1, 2] });
        expect(database.setArchived).toHaveBeenLastCalledWith([2], true);
        expect(r.body).toMatchObject({ success: true, busy: [1] });
        r = await request(app).post('/api/history/archive').send({ ids: [1] });
        expect(r.status).toBe(409);
        r = await request(app).post('/api/history/archive').send({ ids: [1], archived: false });   // désarchiver : permis
        expect(database.setArchived).toHaveBeenLastCalledWith([1], false);
    });
    test('sans ids : refus', async () => {
        const r = await request(app).post('/api/history/archive').send({});
        expect(r.status).toBe(400);
        expect(database.setArchived).not.toHaveBeenCalled();
    });
});
