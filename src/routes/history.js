const express = require('express');
const database = require('../models/database');
const fs = require('fs-extra');
const path = require('path');
const jobRegistry = require('../services/jobRegistry');
const aiActions = require('../services/aiActions');
const { UPLOADS_DIR, appCopyOf } = require('../utils/filePaths');

const router = express.Router();

const BUSY_STATUS = new Set(['transcribing', 'pending', 'uploading', 'organizing']);
const AI_KINDS = ['correct', 'report', 'speakers'];
const MAX_IDS = 500;

/** Une transcription sur laquelle quelque chose tourne encore (transcription en file ou en cours, action IA). */
function isBusy(t) {
    if (BUSY_STATUS.has(t.status)) return true;
    const job = jobRegistry.get(t.id);
    if (job && (job.status === 'running' || job.status === 'queued')) return true;
    if (jobRegistry.isCompacting(t.id)) return true;            // la copie audio est encore en train d'être réduite
    return AI_KINDS.some(k => aiActions.isRunning(t.id, k));
}

/**
 * Efface une transcription et sa copie audio. La ligne reste si la copie ne peut pas être effacée.
 * @returns {Promise<{ok: true, freed: number} | {ok: false, error: string}>}
 */
async function deleteOne(t, uploadsDir = UPLOADS_DIR) {
    if (isBusy(t)) return { ok: false, error: 'Travail en cours : attendez la fin ou laissez-le se terminer.' };
    let freed = 0;
    const copy = appCopyOf(t.file_path, uploadsDir);
    if (copy && !(await database.countOtherUsers(t.id, path.basename(copy)))) {
        try {
            const st = await fs.stat(copy);
            await fs.unlink(copy);
            freed = st.size;
        } catch (e) {
            if (e.code !== 'ENOENT') return { ok: false, error: 'La copie audio n’a pas pu être effacée.' };
        }
    }
    await database.deleteTranscription(t.id);
    const job = jobRegistry.get(t.id);
    if (job) jobRegistry.remove(t.id);
    return { ok: true, freed };
}

/** Ids entiers positifs, sans doublon. @returns {number[]|null} null si la liste dépasse MAX_IDS (refusée, jamais tronquée) */
function parseIds(body) {
    const raw = body && Array.isArray(body.ids) ? body.ids : [];
    const ids = [...new Set(raw.filter(x => /^\d+$/.test(String(x))).map(Number).filter(n => n > 0))];
    return ids.length > MAX_IDS ? null : ids;
}
const TOO_MANY = `Pas plus de ${MAX_IDS} transcriptions à la fois.`;

// Get all transcriptions
router.get('/', async (req, res) => {
    try {
        const transcriptions = await database.getAllTranscriptions();
        res.json({ success: true, transcriptions });
    } catch (error) {
        console.error('History error:', error);
        res.status(500).json({ success: false, error: 'Failed to get history' });
    }
});

// Search transcriptions
router.get('/search', async (req, res) => {
    try {
        const query = req.query.q;
        if (!query) return res.status(400).json({ success: false, error: 'Search query required' });
        const transcriptions = await database.searchTranscriptions(query);
        res.json({ success: true, transcriptions });
    } catch (error) {
        console.error('Search error:', error);
        res.status(500).json({ success: false, error: 'Search failed' });
    }
});

// Archiver ou désarchiver plusieurs transcriptions : { ids, archived }
router.post('/archive', async (req, res) => {
    try {
        const ids = parseIds(req.body);
        if (!ids) return res.status(400).json({ success: false, error: TOO_MANY });
        if (!ids.length) return res.status(400).json({ success: false, error: 'Aucune transcription choisie.' });
        // une transcription en cours reste visible dans « En cours » : on ne l'archive pas (désarchiver reste permis)
        const archiving = req.body.archived !== false;
        const free = [], busy = [];
        for (const id of ids) {
            const t = await database.getTranscriptionById(id);
            if (t && archiving && isBusy(t)) busy.push(id); else if (t) free.push(id);
        }
        const changed = await database.setArchived(free, archiving);
        if (busy.length && !free.length) {
            return res.status(409).json({ success: false, error: 'Transcription en cours : elle pourra être archivée une fois terminée.', busy });
        }
        res.json({ success: true, changed, busy, total: await database.countTranscriptions() });
    } catch (error) {
        console.error('Archive error:', error);
        res.status(500).json({ success: false, error: 'L’archivage a échoué.' });
    }
});

// Supprimer plusieurs transcriptions et leurs copies audio : { ids, confirm: 'delete' }
router.post('/delete', async (req, res) => {
    try {
        if (!req.body || req.body.confirm !== 'delete') {
            return res.status(400).json({ success: false, error: 'Tapez « delete » pour confirmer.' });
        }
        const ids = parseIds(req.body);
        if (!ids) return res.status(400).json({ success: false, error: TOO_MANY });
        if (!ids.length) return res.status(400).json({ success: false, error: 'Aucune transcription choisie.' });
        const deleted = []; const failed = []; let freedBytes = 0;
        for (const id of ids) {
            let t = null;
            try {
                t = await database.getTranscriptionById(id);
                if (!t) { deleted.push(id); continue; }           // déjà effacée : rien à refaire
                const r = await deleteOne(t);
                if (r.ok) { deleted.push(id); freedBytes += r.freed; }
                else failed.push({ id, name: t.original_filename, error: r.error });
            } catch (e) {
                console.error('Delete error:', id, e);
                failed.push({ id, name: t ? t.original_filename : `n° ${id}`, error: 'Effacement impossible.' });
            }
        }
        res.json({ success: failed.length === 0, deleted, failed, freedBytes, total: await database.countTranscriptions() });
    } catch (error) {
        console.error('Bulk delete error:', error);
        res.status(500).json({ success: false, error: 'La suppression a échoué.' });
    }
});

// Supprimer une transcription (fiche : confirmation simple)
router.delete('/:id', async (req, res) => {
    try {
        const t = await database.getTranscriptionById(req.params.id);
        if (!t) return res.status(404).json({ success: false, error: 'Transcription not found' });
        const r = await deleteOne(t);
        if (!r.ok) return res.status(409).json({ success: false, error: r.error });
        res.json({ success: true, message: 'Transcription deleted', freedBytes: r.freed });
    } catch (error) {
        console.error('Delete transcription error:', error);
        res.status(500).json({ success: false, error: 'Failed to delete transcription' });
    }
});

module.exports = router;
module.exports.deleteOne = deleteOne;
module.exports.isBusy = isBusy;
