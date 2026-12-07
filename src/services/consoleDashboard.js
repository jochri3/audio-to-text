/**
 * Console view of the job registry: one table instead of interleaved progress lines.
 *
 *  ID   Fichier          Audio    Moteur                 Avancement        Écoulé  Reste
 *  153  Réunion ABC 1    45 min   local large-v3-turbo   ██████████ 100 %   7:16   terminé
 *  155  Réunion ABC 2    1 h 26   local large-v3-turbo   █████░░░░░  52 %   9:40   ~9 min
 *
 * Printed when something meaningful changes (job queued/started/finished, a chunk completed) and at most every
 * MIN_INTERVAL_MS otherwise — a snapshot, not an in-place redraw, so other log lines never corrupt it.
 */
const { fmtDuration, fmtClock, fmtElapsed, engineLabel } = require('../utils/format');

const MIN_INTERVAL_MS = parseInt(process.env.CONSOLE_TABLE_INTERVAL_MS || '15000', 10);
const BAR = 10;

const trunc = (s, n) => { const t = String(s || ''); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const baseName = f => String(f || '').normalize('NFC').replace(/\.[a-z0-9]{2,5}$/i, '');
const bar = pct => { const f = Math.round((Math.max(0, Math.min(100, pct)) / 100) * BAR); return `${'█'.repeat(f)}${'░'.repeat(BAR - f)} ${String(Math.round(pct)).padStart(3)} %`; };

function remaining(job) {
    if (job.status === 'done') return 'terminé';
    if (job.status === 'error') return 'erreur';
    if (job.status === 'queued') return `file (${job.position})`;
    if (job.etaSec === null || job.etaSec === undefined) return '…';
    return job.etaSec < 60 ? '< 1 min' : `~${fmtDuration(job.etaSec)}`;
}

/** Pure: jobs (registry snapshots) → table text. */
function renderTable(jobs) {
    const rows = jobs.map(j => [
        `#${j.id}`, trunc(baseName(j.file), 30), j.audioSec ? fmtDuration(j.audioSec) : '…', engineLabel(j.engine, j.model),
        j.status === 'queued' ? `${'░'.repeat(BAR)}   0 %` : bar(j.status === 'done' ? 100 : j.percent),
        j.startedAt ? fmtClock(j.elapsedSec) : '—', remaining(j),
    ]);
    const head = ['ID', 'Fichier', 'Audio', 'Moteur', 'Avancement', 'Écoulé', 'Reste'];
    const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => r[i].length)));
    const line = r => ` ${r.map((c, i) => c.padEnd(w[i])).join('  ')}`.trimEnd();
    return [line(head), ` ${w.map(n => '─'.repeat(n)).join('  ')}`, ...rows.map(line)].join('\n');
}

/** Pure: one-line result for a finished or failed job. */
function summaryLine(job) {
    const name = String(job.file || '').normalize('NFC');
    if (job.status === 'error') return `✖ #${job.id} ${name} — échec après ${fmtElapsed(job.elapsedSec)} : ${job.error}`;
    const parts = [
        job.audioSec ? `${fmtDuration(job.audioSec)} d'audio en ${fmtElapsed(job.elapsedSec)}` : `en ${fmtElapsed(job.elapsedSec)}`,
        job.speed ? `${String(job.speed).replace('.', ',')}× le temps réel` : null,
        job.language || null,
        job.chars !== null && job.chars !== undefined ? `${Number(job.chars).toLocaleString('fr-FR')} caractères` : null,
        engineLabel(job.engine, job.model),
        job.engine === 'local' ? '0 $' : (job.engine ? 'payant (OpenAI)' : null),
    ].filter(Boolean);
    return `✔ #${job.id} ${name} — ${parts.join(' · ')}`;
}

/**
 * @param {import('./jobRegistry').JobRegistry} registry
 * @returns {() => void} detach
 */
function attach(registry, { log = console.log, minIntervalMs = MIN_INTERVAL_MS } = {}) {
    let lastPrint = 0; let timer = null; let lastText = '';
    const session = new Set(); // jobs of the current burst of activity (kept in the table until everything is idle)

    const print = () => {
        timer = null;
        const jobs = registry.list().filter(j => session.has(j.id));
        if (!jobs.length) return;
        const text = renderTable(jobs);
        if (text === lastText) return;
        lastText = text; lastPrint = Date.now();
        log(`\n${text}\n`);
        if (registry.activeCount() === 0) { session.clear(); lastText = ''; }
    };
    let dueAt = 0;
    const schedule = delay => {
        const due = Date.now() + delay;
        if (timer && due >= dueAt) return;          // an earlier (or equal) print is already planned
        if (timer) clearTimeout(timer);
        dueAt = due; timer = setTimeout(print, delay); if (timer.unref) timer.unref();
    };

    const onChange = (job, kind) => {
        session.add(job.id);
        if (kind === 'finished' || kind === 'failed') log(summaryLine(job));
        if (kind === 'progress' || kind === 'info') { if (Date.now() - lastPrint >= minIntervalMs) schedule(0); return; }
        // queued / started / chunk / finished / failed: print soon, grouped (several uploads arrive together)
        const wait = kind === 'chunk' ? Math.max(0, Math.min(minIntervalMs, minIntervalMs - (Date.now() - lastPrint))) : 400;
        schedule(wait);
    };
    registry.on('change', onChange);
    return () => { registry.off('change', onChange); if (timer) clearTimeout(timer); };
}

module.exports = { attach, renderTable, summaryLine };
