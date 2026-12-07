const { JobRegistry } = require('../../src/services/jobRegistry');
const { renderTable, summaryLine, attach } = require('../../src/services/consoleDashboard');

describe('JobRegistry', () => {
    let t; let reg;
    beforeEach(() => { t = 1_000_000; reg = new JobRegistry({ now: () => t }); });

    it('tracks queue positions and moves a job through its life', () => {
        reg.add(1, { file: 'a.m4a' }); t += 10; reg.add(2, { file: 'b.m4a' }); t += 10; reg.add(3, { file: 'c.m4a' });
        expect(reg.get(2)).toMatchObject({ status: 'queued', position: 2, message: "En file d'attente (position 2)" });
        reg.start(1, { engine: 'local', model: 'large-v3-turbo' });
        expect(reg.get(2).position).toBe(1);
        expect(reg.activeCount()).toBe(3);
        expect(reg.list().map(j => j.id)).toEqual(['1', '2', '3']);
    });

    it('derives a real ETA from audio seconds done, and counts it down between updates', () => {
        reg.add(7, { file: 'x.mp4' }); reg.start(7, { engine: 'local', model: 'large-v3-turbo' });
        reg.progress(7, { stage: 'transcribing', percent: 12, audioSec: 6000, doneSec: 0, chunk: 1, chunks: 10 });
        expect(reg.get(7).etaSec).toBeNull();
        t += 60_000; // one minute of work transcribed 600 s of audio → 10× realtime, 5400 s left → 540 s
        reg.progress(7, { percent: 20, doneSec: 600, chunk: 2, chunks: 10 });
        expect(reg.get(7)).toMatchObject({ etaSec: 540, speed: 10, chunk: 2, percent: 20 });
        t += 40_000;
        expect(reg.get(7).etaSec).toBe(500);
        expect(reg.get(7).elapsedSec).toBe(100);
    });

    it('records the outcome and reports speed over the whole job', () => {
        reg.add(9, { file: 'r.m4a' }); reg.start(9, { engine: 'api', model: 'gpt-transcribe' });
        t += 436_000;
        reg.finish(9, { audioSec: 2700, chars: 35059, language: 'fr' });
        expect(reg.get(9)).toMatchObject({ status: 'done', percent: 100, elapsedSec: 436, speed: 6.2, chars: 35059 });
        reg.add(10, { file: 'bad.m4a' }); reg.start(10, {}); reg.fail(10, new Error('whisper.cpp a échoué'));
        expect(reg.get(10)).toMatchObject({ status: 'error', error: 'Error: whisper.cpp a échoué' });
        expect(reg.activeCount()).toBe(0);
    });

    it('ignores progress for unknown or finished jobs and forgets old results', () => {
        expect(reg.progress(99, { percent: 50 })).toBeNull();
        reg.add(1, {}); reg.start(1, {}); reg.finish(1, {});
        expect(reg.progress(1, { percent: 50 })).toBeNull();
        t += 31 * 60 * 1000;
        expect(reg.list()).toEqual([]);
    });

    it('accepts late facts such as the probed audio length', () => {
        reg.add(4, { file: 'v.mp4' });
        reg.setInfo(4, { audioSec: 9000 });
        expect(reg.get(4).audioSec).toBe(9000);
        expect(reg.setInfo(404, { audioSec: 1 })).toBeNull();
    });

    it('emits the kind of change (chunk vs progress) for the dashboard', () => {
        const kinds = []; reg.on('change', (_j, k) => kinds.push(k));
        reg.add(1, {}); reg.start(1, {});
        reg.progress(1, { percent: 5, message: 'Extraction' });
        reg.progress(1, { percent: 12, audioSec: 100, doneSec: 0, chunk: 1, chunks: 2 });
        reg.progress(1, { percent: 50, doneSec: 50, chunk: 2, chunks: 2 });
        reg.finish(1, {});
        expect(kinds).toEqual(['queued', 'started', 'progress', 'chunk', 'chunk', 'finished']);
    });
});

describe('consoleDashboard', () => {
    const jobs = [
        { id: '153', file: 'Réunion ABC 1.m4a', audioSec: 2700, engine: 'local', model: 'large-v3-turbo', status: 'done', percent: 100, startedAt: 1, elapsedSec: 436, etaSec: null, speed: 6.2, language: 'fr', chars: 35059 },
        { id: '155', file: 'Réunion ABC 2.m4a', audioSec: 5160, engine: 'local', model: 'large-v3-turbo', status: 'running', percent: 52, startedAt: 1, elapsedSec: 580, etaSec: 540 },
        { id: '156', file: 'x.mp4', audioSec: null, engine: null, model: null, status: 'queued', percent: 0, startedAt: null, elapsedSec: 0, position: 1 },
    ];

    it('renders an aligned table with bars, elapsed time and what is left', () => {
        const lines = renderTable(jobs).split('\n');
        expect(lines[0]).toMatch(/ID\s+Fichier\s+Audio\s+Moteur\s+Avancement\s+Écoulé\s+Reste/);
        expect(lines[2]).toMatch(/#153\s+Réunion ABC 1\s+45 min\s+local large-v3-turbo\s+██████████ 100 %\s+7:16\s+terminé/);
        expect(lines[3]).toMatch(/#155\s+Réunion ABC 2\s+1 h 26\s+local large-v3-turbo\s+█████░░░░░\s+52 %\s+9:40\s+~9 min/);
        expect(lines[4]).toMatch(/#156\s+x\s+…\s+—\s+░░░░░░░░░░\s+0 %\s+—\s+file \(1\)/);
        const starts = lines.slice(2).map(l => l.indexOf('local') >= 0 ? l.indexOf('local') : null).filter(x => x !== null);
        expect(new Set(starts).size).toBe(1); // columns line up
    });

    it('summarises a result in one line, with the cost side visible', () => {
        expect(summaryLine(jobs[0])).toBe("✔ #153 Réunion ABC 1.m4a — 45 min d'audio en 7 min 16 · 6,2× le temps réel · fr · 35 059 caractères · local large-v3-turbo · 0 $".replace(/ (?=059)/, ' '));
        expect(summaryLine({ id: '9', file: 'a.m4a', status: 'done', elapsedSec: 30, engine: 'api', model: 'gpt-transcribe' })).toContain('OpenAI gpt-transcribe · payant (OpenAI)');
        expect(summaryLine({ id: '9', file: 'a.m4a', status: 'error', elapsedSec: 5, error: 'ffmpeg 1' })).toBe('✖ #9 a.m4a — échec après 5 s : ffmpeg 1');
    });

    it('prints a table when jobs change and a summary line when one finishes', async () => {
        const reg = new JobRegistry(); const out = [];
        const detach = attach(reg, { log: s => out.push(s), minIntervalMs: 20 });
        reg.add(1, { file: 'a.m4a' }); reg.start(1, { engine: 'local', model: 'large-v3-turbo' });
        reg.finish(1, { audioSec: 60, chars: 10, language: 'fr' });
        await new Promise(r => setTimeout(r, 500));
        detach();
        expect(out.some(s => s.startsWith('✔ #1 a.m4a'))).toBe(true);
        expect(out.some(s => /#1\s+a\s+1 min/.test(s) && s.includes('terminé'))).toBe(true);
    });
});
