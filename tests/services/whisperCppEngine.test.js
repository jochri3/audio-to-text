const fs = require('fs');
const os = require('os');
const path = require('path');

describe('whisperCppEngine', () => {
    let engine;
    let dir;

    beforeEach(() => {
        jest.resetModules();
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wcpp-test-'));
        process.env.WHISPER_CPP_MODEL_DIR = dir;
        process.env.WHISPER_CPP_BIN = path.join(dir, 'whisper-cli');
        engine = require('../../src/services/whisperCppEngine');
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
        delete process.env.WHISPER_CPP_MODEL_DIR;
        delete process.env.WHISPER_CPP_BIN;
    });

    it('only handles the whisper.cpp models (others stay on the Python engine)', () => {
        expect(engine.handles('large-v3-turbo')).toBe(true);
        expect(engine.handles('medium')).toBe(false);
        expect(engine.handles('constructor')).toBe(false);
    });

    it('reports a missing binary, then a missing model, with an actionable message', () => {
        expect(engine.status('large-v3-turbo')).toMatchObject({ available: false, error: expect.stringContaining('brew install whisper-cpp') });
        fs.writeFileSync(process.env.WHISPER_CPP_BIN, '');
        const st = engine.status('large-v3-turbo');
        expect(st.available).toBe(false);
        expect(st.error).toContain('ggml-large-v3-turbo.bin');
        fs.writeFileSync(path.join(dir, 'ggml-large-v3-turbo.bin'), 'x');
        expect(engine.status('large-v3-turbo').available).toBe(true);
    });

    it('fails cleanly (no throw) when the engine is not installed', async () => {
        const r = await engine.transcribe('/nonexistent.mp4', { model: 'large-v3-turbo' });
        expect(r.success).toBe(false);
        expect(typeof r.error).toBe('string');
    });

    it('drops subtitle-credit hallucinations but never real speech', () => {
        for (const t of ['Sous-titrage Société Radio-Canada', "Sous-titres réalisés par la communauté d'Amara.org", "Sous-titrage ST' 501", 'Subtitles by the Amara.org community', ' sous-titres faits par la communauté. '])
            expect(engine.isCreditHallucination(t)).toBe(true);
        for (const t of ['Merci à vous de nous avoir suivis.', 'Le sous-titrage de cette émission coûte cher, vous le savez.', 'Radio-Canada a publié un rapport sur le sujet hier soir, et je voudrais y revenir longuement.', 'Thanks for watching.', ''])
            expect(engine.isCreditHallucination(t)).toBe(false);
    });

    describe('planChunks', () => {
        const silenceAt = offset => ({ findSilenceNear: jest.fn(async (_p, around) => around + offset) });

        it('keeps a short file in one chunk without probing for silences', async () => {
            const c = silenceAt(0);
            expect(await engine.planChunks('x.wav', 300, c)).toEqual([0, 300]);
            expect(c.findSilenceNear).not.toHaveBeenCalled();
        });

        it('cuts a 4-hour file every ~10 minutes at the silence found near each target', async () => {
            const bounds = await engine.planChunks('x.wav', 4 * 3600, silenceAt(7.5));
            expect(bounds[0]).toBe(0);
            expect(bounds[bounds.length - 1]).toBe(4 * 3600);
            expect(bounds.length - 1).toBe(24);
            expect(bounds[1]).toBe(607.5);
            for (let i = 1; i < bounds.length; i++) expect(bounds[i] - bounds[i - 1]).toBeGreaterThanOrEqual(60);
        });

        it('never leaves a tiny last chunk and survives a failing silence probe', async () => {
            const failing = { findSilenceNear: jest.fn(async () => { throw new Error('ffmpeg'); }) };
            const bounds = await engine.planChunks('x.wav', 1230, failing); // 20 min 30 s
            expect(bounds).toEqual([0, 600, 1230]);
        });
    });
});
