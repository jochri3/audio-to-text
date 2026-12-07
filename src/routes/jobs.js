/**
 * What the server is doing right now — queued, running and recently finished transcriptions, straight from the
 * job registry. Polled by the history page and the detail page.
 */
const express = require('express');
const jobRegistry = require('../services/jobRegistry');
const aiActions = require('../services/aiActions');

const router = express.Router();

router.get('/', (req, res) => {
    const jobs = jobRegistry.list();
    const ai = aiActions.list();
    // « payant » = transcription OpenAI en file ou en cours, ou action IA en cours
    const paid = jobs.filter(j => j.engine === 'api' && (j.status === 'queued' || j.status === 'running')).length + ai.length;
    res.json({ success: true, active: jobRegistry.activeCount(), jobs, ai, paid });
});

router.get('/:id', (req, res) => {
    const job = jobRegistry.get(req.params.id);
    res.json({ success: true, job });
});

module.exports = router;
