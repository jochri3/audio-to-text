/**
 * Actions payantes : au-delà de 1 $, le serveur exige le prix montré à la personne (confirmedCost) et refuse s'il ne
 * couvre pas le prix calculé au moment du clic. Remplacer un contenu payé exige { replace: true }.
 * Services simulés : aucun appel réel.
 */
const express = require('express');
const request = require('supertest');

const mockStore = {};
jest.mock('../../src/models/database', () => ({
    getTranscriptionById: jest.fn(async id => mockStore[id] || null),
    updateTranscription: jest.fn(async () => ({})),
}));
jest.mock('../../src/services/transcriptionService', () => ({ enqueue: jest.fn() }));
const mockCompleteText = jest.fn(async (_s, user) => ({ success: true, text: user.split('"""')[1] ? user.split('"""')[1].trim() : 'ok' }));
jest.mock('../../src/services/textProvider', () => ({ getService: jest.fn(async () => ({ service: { completeText: mockCompleteText }, provider: 'anthropic' })) }));

const pricing = require('../../src/config/pricing');
const app = express();
app.use(express.json());
app.use('/api/transcription', require('../../src/routes/transcription'));

const big = 'Une phrase de réunion assez ordinaire. '.repeat(6000);   // ≈ 230 000 caractères
beforeEach(() => {
    mockCompleteText.mockClear();
    mockStore['1'] = { id: 1, status: 'completed', transcription: big };
    mockStore['2'] = { id: 2, status: 'completed', transcription: 'Court.', corrected_transcription: 'Court, corrigé.' };
});

test('au-delà de 1 $ : refus sans prix confirmé, ou avec un prix confirmé trop bas', async () => {
    const cost = pricing.correctionCost(big.length, 'anthropic');
    expect(cost).toBeGreaterThan(1);
    let r = await request(app).post('/api/transcription/correct/1').send({});
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ needConfirm: true, cost });
    r = await request(app).post('/api/transcription/correct/1').send({ confirm: true });
    expect(r.status).toBe(409);
    r = await request(app).post('/api/transcription/correct/1').send({ confirmedCost: cost / 2 });
    expect(r.status).toBe(409);
    expect(mockCompleteText).not.toHaveBeenCalled();
    r = await request(app).post('/api/transcription/correct/1').send({ confirmedCost: cost });
    expect(r.status).toBe(200);
    expect(mockCompleteText).toHaveBeenCalled();
});

test('remplacer un contenu déjà payé exige replace', async () => {
    let r = await request(app).post('/api/transcription/correct/2').send({});
    expect(r.status).toBe(409);
    expect(r.body.needReplace).toBe(true);
    expect(mockCompleteText).not.toHaveBeenCalled();
    r = await request(app).post('/api/transcription/correct/2').send({ replace: true });
    expect(r.status).toBe(200);
});
