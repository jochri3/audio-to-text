/**
 * Actions IA payantes en cours (corriger, rédiger le compte rendu, identifier les locuteurs).
 * Sert à la pastille « travail payant en cours » et à refuser un doublon. En mémoire seulement.
 */
const running = new Map();
const key = (id, kind) => `${id}:${kind}`;

module.exports = {
    /** @returns {boolean} false si la même action tourne déjà sur cette transcription */
    start(id, kind, info = {}) {
        const k = key(id, kind);
        if (running.has(k)) return false;
        running.set(k, { id: String(id), kind, startedAt: Date.now(), progress: null, ...info });
        return true;
    },
    progress(id, kind, done, total) { const a = running.get(key(id, kind)); if (a) a.progress = { done, total }; },
    finish(id, kind) { running.delete(key(id, kind)); },
    isRunning(id, kind) { return running.has(key(id, kind)); },
    list() { return [...running.values()].map(a => ({ ...a, elapsedSec: Math.round((Date.now() - a.startedAt) / 1000) })); },
};
