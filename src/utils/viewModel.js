/**
 * Ce que les pages affichent, calculé côté serveur : groupes de l'historique, paragraphes du texte, compte rendu en
 * HTML sûr, prix de chaque action. Aucune écriture en base.
 */
const { marked } = require('marked');
const pricing = require('../config/pricing');
const { reportView, versionsOf, correctedStatus } = require('../services/textActions');
const { parseDbTimestamp, fmtDuration } = require('./format');
const { copySize } = require('./filePaths');

const escapeHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Markdown produit par l'IA → HTML. Le HTML brut éventuel est neutralisé avant le rendu (jamais interprété). */
function markdownToSafeHtml(md) {
    const neutral = String(md || '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
    return marked.parse(neutral, { gfm: true, breaks: false })
        .replace(/href="\s*(?:javascript|data|vbscript):[^"]*"/gi, 'href="#"');   // aucun lien exécutable
}

const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** « Aujourd’hui », « Hier », « Cette semaine », puis « Novembre 2026 »… */
function groupLabel(created, now = new Date()) {
    const d = parseDbTimestamp(created);
    const days = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
    if (days <= 0) return 'Aujourd’hui';
    if (days === 1) return 'Hier';
    if (days < 7) return 'Cette semaine';
    const m = MONTHS[d.getMonth()];
    return `${m.charAt(0).toUpperCase()}${m.slice(1)} ${d.getFullYear()}`;
}

/** « 09:12 » aujourd’hui, « 4 déc. » cette année, « 4 déc. 2025 » sinon. */
function shortDate(created, now = new Date()) {
    const d = parseDbTimestamp(created);
    if (startOfDay(d).getTime() === startOfDay(now).getTime()) return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    const opts = { day: 'numeric', month: 'short' };
    if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
    return d.toLocaleDateString('fr-FR', opts);
}

/** Paragraphes lisibles : les lignes vides du texte, sinon des blocs de 4 phrases. */
function paragraphs(text) {
    const t = String(text || '').trim();
    if (!t) return [];
    const blocks = t.split(/\n\s*\n/).map(s => s.trim()).filter(Boolean);
    if (blocks.length > 1) return blocks;
    const sentences = t.match(/[^.!?…]+[.!?…]+["»”]?\s*|[^.!?…]+$/g) || [t];
    const out = [];
    for (let i = 0; i < sentences.length; i += 4) out.push(sentences.slice(i, i + 4).join('').trim());
    return out.filter(Boolean);
}

const parse = s => { try { return s ? JSON.parse(s) : null; } catch (_) { return null; } };
const PROVIDER = { anthropic: 'Claude', openai: 'OpenAI' };

/** Tout ce dont la page d'une transcription a besoin. */
function transcriptionPage(t, { provider, fileExists, apiModel = 'gpt-transcribe' }) {
    const versions = versionsOf(t);
    const correction = correctedStatus(t);
    const rv = reportView(t);
    const d = parse(t.diarization);
    const minutes = t.duration ? t.duration / 60 : null;
    const textLen = (t.transcription || t.raw_transcription || '').length;
    const reportSource = correction && correction.complete ? t.corrected_transcription : (t.transcription || t.raw_transcription || '');
    const costs = {
        correct: pricing.correctionCost(textLen, provider),
        report: pricing.reportCost(reportSource.length, provider),
        speakers: minutes ? pricing.diarizationCost(minutes, provider) : null,
        retryApi: minutes ? pricing.transcriptionCost(minutes, apiModel) : null,
    };
    const fmt = Object.fromEntries(Object.entries(costs).map(([k, v]) => [k, pricing.formatCost(v) || 'payant, montant non estimé']));
    let reportMetaLine = null;
    if (rv && rv.kind === 'report' && rv.meta) {
        const when = rv.meta.at ? shortDate(rv.meta.at) : '';
        reportMetaLine = `Rédigé à partir de ${rv.meta.source === 'corrigee' ? 'la transcription corrigée' : 'la transcription'}, par ${PROVIDER[rv.meta.provider] || rv.meta.provider}${when ? `, le ${when}` : ''}`;
    } else if (rv && rv.kind === 'organized') reportMetaLine = 'Ancien « texte organisé », affiché ici comme compte rendu';
    else if (rv && rv.kind === 'synthesis') reportMetaLine = 'Ancienne « synthèse », affichée ici comme compte rendu';
    const speakers = d && Array.isArray(d.turns) ? {
        labels: d.speakers || [...new Set(d.turns.map(x => x.speaker))],
        names: d.speakerNames || {},
        turns: d.turns.map(x => ({ speaker: x.speaker, start: x.start, clock: clockOf(x.start, d.recordedAt), text: x.text })),
    } : null;
    return {
        versions,
        // une corrigée incomplète n'est jamais la version ouverte par défaut
        defaultVersion: correction && correction.complete ? 'corrigee' : 'transcription',
        paragraphs: {
            transcription: paragraphs(t.transcription || t.raw_transcription),
            corrigee: paragraphs(correction && correction.correctedChars ? t.corrected_transcription.slice(0, correction.correctedChars) : t.corrected_transcription),
            corrigeeRest: correction && correction.correctedChars ? paragraphs(t.corrected_transcription.slice(correction.correctedChars)) : [],
        },
        rawDiffers: !!(t.raw_transcription && t.transcription && t.raw_transcription.trim() !== t.transcription.trim()),
        correction,
        report: rv ? { html: markdownToSafeHtml(rv.markdown), metaLine: reportMetaLine, olderHtml: rv.older ? markdownToSafeHtml(rv.older) : null, kind: rv.kind } : null,
        speakers,
        costs, fmt,
        confirmAbove: pricing.CONFIRM_ABOVE,
        provider, providerName: PROVIDER[provider] || provider,
        fileExists,
        durationLabel: t.duration ? fmtDuration(t.duration) : null,
    };
}

const STATE = { completed: 'done', transcribing: 'run', organizing: 'run', pending: 'wait', uploading: 'wait', error: 'error', interrupted: 'interrupted' };
const cut = (s, n) => { const x = String(s || '').trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };

/** Une ligne de l'historique (et de « Récentes ») : état, sous-titre, durée, moteur, date. */
function historyRow(t, now = new Date()) {
    const state = STATE[t.status] || 'wait';
    let sub;
    if (state === 'error') sub = `Erreur : ${cut(t.error_message || 'la transcription a échoué', 90)}`;
    else if (state === 'interrupted') sub = 'Interrompue · à reprendre';
    else if (state === 'run') sub = 'En cours de transcription';
    else if (state === 'wait') sub = 'En attente';
    else sub = [t.has_corrected ? 'Corrigée' : '', t.has_report ? 'Compte rendu' : '', t.has_speakers ? 'Locuteurs' : ''].filter(Boolean).join(' · ') || 'Texte seul';
    return {
        id: t.id, name: t.original_filename, state, sub,
        duration: t.duration ? fmtDuration(t.duration) : '—',
        engine: t.engine === 'api' ? 'OpenAI · payant' : t.engine === 'local' ? 'Sur ce Mac' : '—',
        paid: t.engine === 'api',
        date: shortDate(t.created_at, now),
        group: groupLabel(t.created_at, now),
        archived: !!t.archived_at,
        busy: state === 'run' || state === 'wait',     // ne peut être ni cochée ni supprimée
        bytes: copySize(t.file_path),                  // copie audio gardée par l'app (0 si absente)
    };
}

/** Lignes regroupées par période, dans l'ordre reçu (le plus récent d'abord). */
function groupRows(transcriptions, now = new Date()) {
    const groups = [];
    for (const t of transcriptions) {
        const row = historyRow(t, now);
        const last = groups[groups.length - 1];
        if (last && last.label === row.group) last.rows.push(row);
        else groups.push({ label: row.group, rows: [row] });
    }
    return groups;
}

/** Heure réelle si l'enregistrement la porte, sinon minutes:secondes depuis le début. */
function clockOf(start, recordedAt) {
    const s = Math.max(0, Math.round(start || 0));
    if (recordedAt) {
        const d = new Date(new Date(recordedAt).getTime() + s * 1000);
        if (!Number.isNaN(d.getTime())) return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    }
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

module.exports = { escapeHtml, markdownToSafeHtml, groupLabel, shortDate, paragraphs, transcriptionPage, clockOf, historyRow, groupRows };
