/**
 * Single source of truth for what the server is doing right now: one entry per transcription that is queued,
 * running, or recently finished. The console dashboard, GET /api/jobs, the history page and the progress modal
 * all read from here. In memory only — the durable facts (engine, timings, error) are also written to the database.
 */
const EventEmitter = require('events');

const RECENT_MS = 30 * 60 * 1000; // finished jobs stay visible this long

class JobRegistry extends EventEmitter {
    constructor({ now = () => Date.now() } = {}) {
        super();
        this.setMaxListeners(50);
        this.jobs = new Map();
        this.now = now;
        this.compacting = new Set();   // copie audio en cours de réduction après la transcription (ne pas effacer)
    }

    /** La copie d'une transcription terminée est en train d'être réduite en MP3 : elle ne doit pas être effacée. */
    setCompacting(id, on) { if (on) this.compacting.add(String(id)); else this.compacting.delete(String(id)); }
    isCompacting(id) { return this.compacting.has(String(id)); }

    _change(job, kind) { job.updatedAt = this.now(); this.emit('change', this.snapshot(job), kind); }

    /** A transcription entered the queue. */
    add(id, info = {}) {
        const key = String(id);
        const job = {
            id: key, file: info.file || '', sizeBytes: info.sizeBytes ?? null,
            status: 'queued', stage: 'queued', percent: 0, message: "En file d'attente",
            engine: info.engine || null, model: null, audioSec: info.audioSec ?? null, doneSec: null, chunk: null, chunks: null,
            queuedAt: this.now(), startedAt: null, finishedAt: null, progressAt: null, etaAtProgressSec: null, transcribeStartedAt: null,
            chars: null, language: null, error: null, updatedAt: this.now(),
        };
        this.jobs.set(key, job);
        this._change(job, 'queued');
        return job;
    }

    /** Work actually begins (a queue slot opened). */
    start(id, { engine = null, model = null } = {}) {
        const job = this.jobs.get(String(id)) || this.add(id);
        Object.assign(job, { status: 'running', stage: 'starting', message: 'Démarrage…', engine, model, startedAt: this.now() });
        this._change(job, 'started');
        return job;
    }

    /**
     * @param {object} p  stage, percent, message; optionally audioSec + doneSec (seconds of audio already transcribed)
     *                    and chunk/chunks — these give a real ETA instead of a guess.
     */
    progress(id, p = {}) {
        const job = this.jobs.get(String(id));
        if (!job || job.status !== 'running') return null;
        const prevChunk = job.chunk;
        if (p.stage) job.stage = p.stage;
        if (typeof p.percent === 'number') job.percent = Math.max(0, Math.min(100, Math.round(p.percent)));
        if (p.message) job.message = p.message;
        if (p.audioSec) job.audioSec = p.audioSec;
        if (p.chunks) { job.chunk = p.chunk; job.chunks = p.chunks; }
        if (typeof p.doneSec === 'number') {
            const t = this.now();
            if (job.transcribeStartedAt === null) job.transcribeStartedAt = t;
            job.doneSec = p.doneSec;
            const spent = (t - job.transcribeStartedAt) / 1000;
            job.etaAtProgressSec = (p.doneSec > 0 && job.audioSec && spent > 0) ? (job.audioSec - p.doneSec) / (p.doneSec / spent) : null;
            job.progressAt = t;
        }
        this._change(job, job.chunk !== prevChunk ? 'chunk' : 'progress');
        return job;
    }

    /** Late facts about a job (e.g. the audio length once probed). */
    setInfo(id, patch = {}) {
        const job = this.jobs.get(String(id));
        if (!job) return null;
        if (patch.audioSec && !job.audioSec) job.audioSec = patch.audioSec;
        if (patch.file) job.file = patch.file;
        this._change(job, 'info');
        return job;
    }

    finish(id, { audioSec, chars, language } = {}) {
        const job = this.jobs.get(String(id));
        if (!job) return null;
        Object.assign(job, { status: 'done', stage: 'complete', percent: 100, message: 'Terminé', finishedAt: this.now(), etaAtProgressSec: null });
        if (audioSec) job.audioSec = audioSec;
        if (chars !== undefined) job.chars = chars;
        if (language) job.language = language;
        this._change(job, 'finished');
        this.prune();
        return job;
    }

    fail(id, error) {
        const job = this.jobs.get(String(id));
        if (!job) return null;
        Object.assign(job, { status: 'error', stage: 'error', message: 'Erreur', error: String(error || 'Erreur inconnue'), finishedAt: this.now(), etaAtProgressSec: null });
        this._change(job, 'failed');
        this.prune();
        return job;
    }

    remove(id) { this.jobs.delete(String(id)); }

    prune() {
        const limit = this.now() - RECENT_MS;
        for (const [k, j] of this.jobs) if (j.finishedAt && j.finishedAt < limit) this.jobs.delete(k);
    }

    /** Plain object with the derived fields (elapsed, ETA, speed, queue position). */
    snapshot(job) {
        const now = this.now();
        const queued = [...this.jobs.values()].filter(j => j.status === 'queued').sort((a, b) => a.queuedAt - b.queuedAt);
        const end = job.finishedAt || now;
        const elapsedSec = job.startedAt ? Math.max(0, (end - job.startedAt) / 1000) : 0;
        let etaSec = null;
        if (job.status === 'running' && job.etaAtProgressSec !== null) etaSec = Math.max(0, job.etaAtProgressSec - (now - job.progressAt) / 1000);
        let speed = null;
        if (job.status === 'done' && job.audioSec && elapsedSec > 0) speed = job.audioSec / elapsedSec;
        else if (job.status === 'running' && job.doneSec > 0 && job.transcribeStartedAt) speed = job.doneSec / Math.max(1, (job.progressAt - job.transcribeStartedAt) / 1000);
        const position = job.status === 'queued' ? queued.indexOf(job) + 1 : null;
        const { progressAt, etaAtProgressSec, transcribeStartedAt, ...pub } = job;
        return {
            ...pub, elapsedSec: Math.round(elapsedSec), etaSec: etaSec === null ? null : Math.round(etaSec),
            speed: speed === null ? null : +speed.toFixed(1), position,
            message: job.status === 'queued' ? `En file d'attente (position ${position})` : job.message,
        };
    }

    get(id) { const j = this.jobs.get(String(id)); return j ? this.snapshot(j) : null; }

    /** Running first (oldest first), then queued in order, then recently finished (latest first). */
    list() {
        this.prune();
        const rank = { running: 0, queued: 1, done: 2, error: 2 };
        return [...this.jobs.values()].sort((a, b) => (rank[a.status] - rank[b.status])
            || (a.status === 'running' ? a.startedAt - b.startedAt : a.status === 'queued' ? a.queuedAt - b.queuedAt : b.finishedAt - a.finishedAt))
            .map(j => this.snapshot(j));
    }

    activeCount() { let n = 0; for (const j of this.jobs.values()) if (j.status === 'queued' || j.status === 'running') n++; return n; }
}

const registry = new JobRegistry();
module.exports = registry;
module.exports.JobRegistry = JobRegistry;
