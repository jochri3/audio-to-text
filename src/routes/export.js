/**
 * Export d'une transcription, en texte (.txt) ou en Markdown (.md) seulement (décision du 2026-12-06 : plus de PDF,
 * plus d'export global).
 *   GET /api/export/:id/:format?content=text|report|both&version=transcription|corrigee|locuteur
 * « text » = le texte tel qu'il est affiché (version choisie), « report » = le compte rendu, « both » = les deux.
 */
const express = require('express');
const database = require('../models/database');
const { reportView, correctedStatus } = require('../services/textActions');
const { fmtDuration, parseDbTimestamp } = require('../utils/format');

const router = express.Router();

const parse = s => { try { return s ? JSON.parse(s) : null; } catch (_) { return null; } };
const clock = s => { const t = Math.max(0, Math.round(s || 0)); const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), r = t % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`; };

const UNCORRECTED_MARK = '[Suite non corrigée : transcription d’origine]';
const LEGACY_END_MARK = '[Fin de la version corrigée : la suite du texte n’a pas été corrigée, voir la transcription]';

/** Version réellement exportée (une version demandée mais absente retombe sur la transcription). */
function versionOf(t, version) {
    if (version === 'corrigee' && t.corrected_transcription) return 'corrigee';
    if (version === 'locuteur') { const d = parse(t.diarization); if (d && Array.isArray(d.turns) && d.turns.length) return 'locuteur'; }
    return 'transcription';
}

/** Le texte d'une version, prêt à copier. Par locuteur : « [m:ss] Nom : texte » par tour de parole. */
function textOf(t, version) {
    if (version === 'corrigee' && t.corrected_transcription) {
        const cs = correctedStatus(t);
        if (cs.correctedChars) return `${t.corrected_transcription.slice(0, cs.correctedChars).trim()}\n\n${UNCORRECTED_MARK}\n\n${t.corrected_transcription.slice(cs.correctedChars).trim()}`;
        if (!cs.complete) return `${t.corrected_transcription.trim()}\n\n${LEGACY_END_MARK}`;
        return t.corrected_transcription;
    }
    if (version === 'locuteur') {
        const d = parse(t.diarization);
        if (d && Array.isArray(d.turns) && d.turns.length) {
            const names = d.speakerNames || {};
            return d.turns.map(x => `[${clock(x.start)}] ${names[x.speaker] || `Locuteur ${x.speaker}`} : ${x.text}`).join('\n\n');
        }
    }
    return t.transcription || t.raw_transcription || '';
}

const VERSION_LABEL = { transcription: 'Transcription', corrigee: 'Transcription corrigée', locuteur: 'Transcription par locuteur' };

function build(t, { content, version, format }) {
    const md = format === 'md';
    const title = String(t.original_filename || 'Transcription').replace(/\.[a-z0-9]{2,5}$/i, '');
    const date = parseDbTimestamp(t.created_at).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });
    const infos = [date, t.duration ? fmtDuration(t.duration) : null, t.engine === 'api' ? 'transcrit par OpenAI' : t.engine === 'local' ? 'transcrit sur ce Mac' : null].filter(Boolean).join(' · ');
    const out = [md ? `# ${title}` : title, infos, ''];
    const rv = reportView(t);
    if ((content === 'report' || content === 'both') && rv) {
        out.push(md ? '## Compte rendu' : 'COMPTE RENDU', '', md ? rv.markdown : rv.markdown.replace(/^#{1,6}\s*/gm, '').replace(/\*\*/g, ''), '');
    }
    if (content === 'text' || content === 'both' || !rv) {
        const v = versionOf(t, version);
        const cs = v === 'corrigee' ? correctedStatus(t) : null;
        const label = `${VERSION_LABEL[v]}${cs && !cs.complete ? ' (incomplète)' : ''}`;
        out.push(md ? `## ${label}` : label.toUpperCase(), '', textOf(t, v), '');
    }
    return out.join('\n');
}

router.get('/:id/:format', async (req, res) => {
    try {
        const format = String(req.params.format || '').toLowerCase() === 'markdown' ? 'md' : String(req.params.format || '').toLowerCase();
        if (!['txt', 'md'].includes(format)) return res.status(400).json({ success: false, error: 'Formats possibles : txt ou md' });
        const t = await database.getTranscriptionById(req.params.id);
        if (!t) return res.status(404).json({ success: false, error: 'Transcription introuvable' });
        const content = ['text', 'report', 'both'].includes(req.query.content) ? req.query.content : 'text';
        const version = ['transcription', 'corrigee', 'locuteur'].includes(req.query.version) ? req.query.version : 'transcription';
        const body = build(t, { content, version, format });
        const base = String(t.original_filename || 'transcription').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[\\/:*?"<>|]+/g, '_');
        const suffix = content === 'report' ? 'compte-rendu' : content === 'both' ? 'texte-et-compte-rendu' : 'texte';
        const name = `${base} – ${suffix}.${format}`;
        res.setHeader('Content-Type', format === 'md' ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
        res.send(body);
    } catch (error) {
        console.error('Export error:', error);
        res.status(500).json({ success: false, error: 'Export impossible' });
    }
});

module.exports = router;
module.exports.build = build;
module.exports.textOf = textOf;
module.exports.UNCORRECTED_MARK = UNCORRECTED_MARK;
module.exports.LEGACY_END_MARK = LEGACY_END_MARK;
