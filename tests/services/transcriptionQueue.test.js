// The queue must start jobs in upload order even when the per-file preparation takes a different time.
jest.mock('../../src/models/database', () => ({
    getTranscriptionById: jest.fn(),
    updateTranscription: jest.fn(async () => ({})),
}));
jest.mock('../../src/services/whisperProvider', () => ({
    getSettings: jest.fn(async () => ({ mode: 'local', model: 'large-v3-turbo', apiModel: 'gpt-transcribe' })),
    transcribe: jest.fn(),
    getProgress: jest.fn(() => null),
}));
jest.mock('../../src/services/audioCompressionService', () => jest.fn().mockImplementation(() => ({ probe: jest.fn(async () => ({ duration: 60 })) })));
jest.mock('../../src/services/openaiService', () => jest.fn());
jest.mock('../../src/services/textProvider', () => ({}));

const database = require('../../src/models/database');
const whisperProvider = require('../../src/services/whisperProvider');
const jobRegistry = require('../../src/services/jobRegistry');
const service = require('../../src/services/transcriptionService');

const wait = ms => new Promise(r => setTimeout(r, ms));

describe('transcription queue', () => {
    it('starts jobs in arrival order, two at a time in local mode, and records the outcome', async () => {
        // record 1 is slow to load, record 2 and 3 are instant: 1 must still start first
        let slowOnce = true; // only the lookup done while QUEUEING file 1 is slow
        database.getTranscriptionById.mockImplementation(async id => {
            if (String(id) === '1' && slowOnce) { slowOnce = false; await wait(60); }
            return { id, original_filename: `f${id}.m4a`, file_path: `/tmp/f${id}.m4a`, file_size: 1000, duration: 60 };
        });
        const started = []; const release = {};
        whisperProvider.transcribe.mockImplementation((_p, opts) => new Promise(res => {
            started.push(opts.transcriptionId);
            release[opts.transcriptionId] = () => res({ success: true, text: 'bonjour', language: 'fr', duration: 60, provider: 'local' });
        }));

        service.enqueue(1); service.enqueue(2); service.enqueue(3);
        await wait(200);
        expect(started).toEqual(['1', '2']);
        expect(jobRegistry.get(3)).toMatchObject({ status: 'queued', position: 1 });
        expect(whisperProvider.transcribe.mock.calls[0][1]).toMatchObject({ mode: 'local', model: 'large-v3-turbo' });

        release['1'](); await wait(100);
        expect(started).toEqual(['1', '2', '3']);
        expect(jobRegistry.get(1)).toMatchObject({ status: 'done', engine: 'local', model: 'large-v3-turbo', chars: 7 });
        const done = database.updateTranscription.mock.calls.find(c => String(c[0]) === '1' && c[1].status === 'completed');
        expect(done[1]).toMatchObject({ transcription: 'bonjour', language: 'fr', error_message: null });
        expect(done[1].processing_seconds).toBeGreaterThanOrEqual(0);
        release['2'](); release['3'](); await wait(100);
        expect(jobRegistry.activeCount()).toBe(0);
    });

    it('uses the engine chosen at upload (free by default), whatever the global setting says', async () => {
        database.getTranscriptionById.mockImplementation(async id => ({ id, original_filename: 'f.m4a', file_path: '/tmp/f.m4a', file_size: 10, duration: 60 }));
        whisperProvider.getSettings.mockResolvedValue({ mode: 'api', model: 'large-v3-turbo', apiModel: 'gpt-transcribe' });
        whisperProvider.transcribe.mockResolvedValue({ success: true, text: 'ok', duration: 60 });
        whisperProvider.transcribe.mockClear();
        await service.enqueue(21); await service.enqueue(22, { engine: 'api' }); await wait(150);
        const modes = Object.fromEntries(whisperProvider.transcribe.mock.calls.map(c => [c[1].transcriptionId, c[1].mode]));
        expect(modes).toEqual({ 21: 'local', 22: 'api' });
        const queued = database.updateTranscription.mock.calls.filter(c => c[1].status === 'pending').map(c => [String(c[0]), c[1].engine]);
        expect(queued).toEqual(expect.arrayContaining([['21', 'local'], ['22', 'api']]));
    });

    it('stores the reason when a transcription fails', async () => {
        database.getTranscriptionById.mockImplementation(async id => ({ id, original_filename: 'bad.m4a', file_path: '/tmp/bad.m4a', file_size: 10, duration: 5 }));
        whisperProvider.transcribe.mockResolvedValue({ success: false, error: 'Fichier audio illisible' });
        await service.enqueue(9); await wait(100);
        expect(jobRegistry.get(9)).toMatchObject({ status: 'error', error: 'Fichier audio illisible' });
        const failed = database.updateTranscription.mock.calls.find(c => String(c[0]) === '9' && c[1].status === 'error');
        expect(failed[1].error_message).toBe('Fichier audio illisible');
    });
});
