/** Small display helpers shared by the console dashboard, the job API and the templates. */

/** 2700 → "45 min", 5160 → "1 h 26", 20 → "20 s" */
function fmtDuration(sec) {
    if (sec === null || sec === undefined || Number.isNaN(+sec)) return '—';
    const s = Math.max(0, Math.round(+sec));
    if (s < 60) return `${s} s`;
    const m = Math.round(s / 60);
    if (m < 60) return `${m} min`;
    return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}

/** 436 → "7:16", 3723 → "1:02:03" */
function fmtClock(sec) {
    if (sec === null || sec === undefined || Number.isNaN(+sec)) return '—';
    const s = Math.max(0, Math.round(+sec));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

/** 436 → "7 min 16", 45 → "45 s", 3723 → "1 h 02" */
function fmtElapsed(sec) {
    if (sec === null || sec === undefined || Number.isNaN(+sec)) return '—';
    const s = Math.max(0, Math.round(+sec));
    if (s < 60) return `${s} s`;
    if (s < 3600) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')}`;
    return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;
}

/**
 * SQLite's CURRENT_TIMESTAMP is UTC without a zone marker ("2026-11-12 14:12:11"); `new Date()` would read it as
 * LOCAL time (the history page showed 14:12 for an upload made at 15:12). Parse it as UTC.
 */
function parseDbTimestamp(value) {
    if (value instanceof Date) return value;
    const s = String(value || '');
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(s)) return new Date(`${s.replace(' ', 'T')}Z`);
    return new Date(s);
}

/** Engine label used everywhere: { engine: 'local', model: 'large-v3-turbo' } → "local large-v3-turbo" */
function engineLabel(engine, model) {
    if (!engine) return '—';
    return `${engine === 'local' ? 'local' : 'OpenAI'}${model ? ` ${model}` : ''}`;
}

module.exports = { fmtDuration, fmtClock, fmtElapsed, parseDbTimestamp, engineLabel };
