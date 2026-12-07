// Page Transcrire (look Atelier) : choisir des fichiers, voir leur durée, choisir le moteur pour le lot
// (« Sur ce Mac » gratuit présélectionné, OpenAI avec son prix), démarrer, suivre la file.
(function () {
    const B = JSON.parse(document.getElementById('boot').textContent);
    const { esc } = AT;
    const EXTS = ['.mp3', '.wav', '.m4a', '.mp4a', '.aac', '.flac', '.ogg', '.opus', '.webm', '.mp4', '.mov', '.avi'];
    const $ = id => document.getElementById(id);
    const drop = $('drop'), input = $('fileInput'), batchEl = $('batch');

    let batch = null;        // { files: [{ file, name, size, dur }], refused: [{ name, why }], engine }
    const uploads = [];      // envois de cette page : { key, name, engine, pct, state, id, error, at }
    let jobs = [];
    const seenStatus = new Map();
    let uid = 0;

    const sizeLabel = b => b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1).replace('.', ',')} Go` : b >= 1024 ** 2 ? `${Math.round(b / 1024 ** 2)} Mo` : `${Math.max(1, Math.round(b / 1024))} Ko`;
    const minLabel = sec => sec < 90 ? '≈ 1 min' : `≈ ${AT.duration(sec)}`;
    const extOf = n => (n.match(/\.[^.]+$/) || [''])[0].toLowerCase();

    // ---------- choisir des fichiers ----------
    function readDuration(file) {
        return new Promise(resolve => {
            const url = URL.createObjectURL(file);
            const el = document.createElement('video');
            let done = false;
            const end = v => { if (done) return; done = true; URL.revokeObjectURL(url); el.removeAttribute('src'); resolve(v); };
            el.preload = 'metadata';
            el.onloadedmetadata = () => end(Number.isFinite(el.duration) && el.duration > 0 ? el.duration : null);
            el.onerror = () => end(null);
            setTimeout(() => end(null), 8000);
            el.src = url;
        });
    }

    function addFiles(list) {
        if (!list || !list.length) return;
        if (!batch) batch = { files: [], refused: [], engine: 'local' };
        for (const file of list) {
            const ext = extOf(file.name);
            const media = EXTS.includes(ext) || /^(audio|video)\//.test(file.type);
            if (!media) { batch.refused.push({ name: file.name, why: 'pas un fichier audio ou vidéo' }); continue; }
            if (file.size > B.maxBytes) { batch.refused.push({ name: file.name, why: `plus de ${sizeLabel(B.maxBytes)}` }); continue; }
            const f = { key: ++uid, file, name: file.name, size: file.size, dur: undefined };
            batch.files.push(f);
            readDuration(file).then(d => { f.dur = d; renderBatch(); });
        }
        renderBatch();
    }

    function totals() {
        const files = batch.files;
        const loading = files.some(f => f.dur === undefined);
        const unknown = files.some(f => f.dur === null);
        const sec = files.reduce((a, f) => a + (f.dur || 0), 0);
        const rate = B.pricing.transcriptionPerMin;
        const cost = unknown || rate === null ? null : Math.round((sec / 60) * rate * 100) / 100;
        const est = engine => (unknown || !B.speed[engine]) ? null : minLabel(sec / B.speed[engine]);
        return { loading, unknown, sec, cost, est };
    }

    function renderBatch() {
        if (!batch || (!batch.files.length && !batch.refused.length)) {
            batch = null; batchEl.hidden = true; batchEl.innerHTML = ''; drop.hidden = false; return;
        }
        drop.hidden = true; batchEl.hidden = false;
        const t = totals(), paid = batch.engine === 'api', n = batch.files.length;
        const priceLabel = AT.cost(t.cost);
        const localOff = !B.localReady, apiOff = !B.openaiKey;
        const title = n ? `${n} fichier${n > 1 ? 's' : ''}${t.sec ? ` · ${AT.duration(t.sec)} au total` : ''}${t.unknown ? ' (durée de certains fichiers inconnue)' : ''}` : 'Aucun fichier utilisable';
        const canStart = n > 0 && !t.loading && !(paid ? apiOff : localOff);
        let hint;
        if (t.loading) hint = 'Lecture des durées…';
        else if (paid && (t.cost === null || t.cost > B.pricing.confirmAbove)) hint = 'Une confirmation sera demandée avant l’envoi.';
        else hint = 'Le moteur est figé pour ce lot au démarrage.';
        batchEl.innerHTML = `
            <h2>${esc(title)}</h2>
            ${batch.files.map(f => `<div class="frow"><span class="ell" title="${esc(f.name)}">${esc(f.name)}</span>
                <span class="hint">${f.dur === undefined ? '…' : f.dur === null ? 'durée inconnue' : AT.duration(f.dur)} · ${sizeLabel(f.size)}</span>
                <button type="button" class="btn3" data-remove="${f.key}" aria-label="Retirer ${esc(f.name)}">Retirer</button></div>`).join('')}
            ${batch.refused.map(f => `<div class="frow no"><span class="ell">${esc(f.name)}</span><span>refusé : ${esc(f.why)}</span></div>`).join('')}
            <button type="button" class="btn3" data-add style="padding-left:0">+ Ajouter des fichiers</button>
            ${n ? `<div class="cards" role="radiogroup" aria-label="Moteur pour ce lot">
                <button type="button" class="ecard" role="radio" data-engine="local" aria-checked="${!paid}" ${localOff ? 'disabled' : ''}>
                    <b>Sur ce Mac</b> <span class="chip free">gratuit</span>
                    <div>${localOff ? 'Moteur local indisponible : voir Réglages' : `${t.est('local') ? `${t.est('local')} · ` : ''}rien ne quitte l’ordinateur`}</div></button>
                <button type="button" class="ecard" role="radio" data-engine="api" aria-checked="${paid}" ${apiOff ? 'disabled' : ''}>
                    <b>OpenAI</b> <span class="chip cost">${esc(t.loading ? '…' : priceLabel)}</span>
                    <div>${apiOff ? 'Clé OpenAI absente : voir Réglages' : `${t.est('api') ? `${t.est('api')} · ` : ''}l’audio est envoyé en ligne · ${esc(B.apiModelName)}`}</div></button>
            </div>` : ''}
            <div style="display:flex;gap:8px;align-items:center;margin-top:14px;flex-wrap:wrap">
                <button type="button" class="btn" data-start ${canStart ? '' : 'disabled'}>Démarrer · ${paid ? esc(t.loading ? '…' : priceLabel) : 'gratuit'}</button>
                <button type="button" class="btn2" data-cancel>Annuler</button>
                <span class="hint">${esc(hint)}</span>
            </div>`;
    }

    batchEl.addEventListener('click', async e => {
        const b = e.target.closest('button'); if (!b || !batch) return;
        if (b.dataset.remove) { batch.files = batch.files.filter(f => String(f.key) !== b.dataset.remove); renderBatch(); return; }
        if (b.hasAttribute('data-add')) { input.click(); return; }
        if (b.hasAttribute('data-cancel')) { batch = null; renderBatch(); return; }
        if (b.dataset.engine) { batch.engine = b.dataset.engine; renderBatch(); batchEl.querySelector(`[data-engine="${batch.engine}"]`).focus(); return; }
        if (b.hasAttribute('data-start')) start();
    });
    batchEl.addEventListener('keydown', e => {
        if (!batch || !e.target.dataset.engine || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
        const other = batch.engine === 'local' ? 'api' : 'local';
        const el = batchEl.querySelector(`[data-engine="${other}"]`);
        if (el && !el.disabled) { e.preventDefault(); el.click(); }
    });

    input.addEventListener('change', () => { addFiles([...input.files]); input.value = ''; });
    ['dragenter', 'dragover'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
    document.addEventListener('dragleave', e => { if (!e.relatedTarget) drop.classList.remove('over'); });
    document.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); addFiles([...(e.dataTransfer.files || [])]); });

    // ---------- démarrer ----------
    async function start() {
        const t = totals();
        let engine = batch.engine;
        if (engine === 'api' && (t.cost === null || t.cost > B.pricing.confirmAbove)) {
            const n = batch.files.length;
            const choice = await AT.modal({
                title: t.cost === null ? 'Lancer un lot payant au montant non estimé ?' : `Lancer un lot payant de ${AT.cost(t.cost)} ?`,
                text: `${n} fichier${n > 1 ? 's' : ''}${t.sec ? `, ${AT.duration(t.sec)} au total,` : ''} ${n > 1 ? 'seront envoyés' : 'sera envoyé'} à OpenAI${t.unknown ? ' (la durée de certains fichiers n’a pas pu être lue)' : ''}. Le même lot sur ce Mac est gratuit${t.est('local') ? ` (${t.est('local')})` : ''}.`,
                actions: [
                    { label: 'Annuler', value: null },
                    ...(B.localReady ? [{ label: 'Faire sur ce Mac', value: 'local' }] : []),
                    { label: `Lancer · ${AT.cost(t.cost)}`, value: 'api', kind: 'primary' },
                ],
            });
            if (!choice) return;
            engine = choice;
        }
        for (const f of batch.files) uploads.push({ key: f.key, name: f.name, file: f.file, engine, pct: 0, state: 'wait', id: null, at: 0 });
        const n = batch.files.length;
        batch = null; renderBatch();
        AT.toast(`${n} fichier${n > 1 ? 's' : ''} ${engine === 'api' ? 'chez OpenAI (payant)' : 'sur ce Mac (gratuit)'} : envoi en cours`);
        pump(); renderQueue();
    }

    let sending = false;
    function pump() {
        if (sending) return;
        const u = uploads.find(x => x.state === 'wait');
        if (!u) return;
        sending = true; u.state = 'upload';
        const fd = new FormData();
        fd.append('engine', u.engine);
        fd.append('audioFile', u.file, u.name);
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/upload');
        xhr.upload.onprogress = e => { if (e.lengthComputable) { u.pct = (e.loaded / e.total) * 100; renderQueue(); } };
        xhr.onload = () => {
            let d = {}; try { d = JSON.parse(xhr.responseText); } catch (_) { /* réponse vide */ }
            if (xhr.status < 300 && d.success) { u.state = 'sent'; u.id = String(d.transcription.id); u.at = Date.now(); }
            else { u.state = 'error'; u.error = /format/i.test(d.error || '') ? 'format refusé' : /large|size/i.test(d.error || '') ? 'fichier trop gros' : (d.error || `erreur ${xhr.status}`); }
            u.file = null; next();
        };
        xhr.onerror = () => { u.state = 'error'; u.error = 'serveur injoignable'; u.file = null; next(); };
        xhr.send(fd);
        function next() { sending = false; renderQueue(); pump(); }
    }
    window.addEventListener('beforeunload', e => { if (uploads.some(u => u.state === 'wait' || u.state === 'upload')) { e.preventDefault(); e.returnValue = ''; } });

    // ---------- file d'attente ----------
    const chip = engine => engine === 'api' ? '<span class="chip cost">payant</span>' : '<span class="chip free">gratuit</span>';
    function jobRow(j) {
        const name = j.file || (uploads.find(u => u.id === j.id) || {}).name || `Transcription ${j.id}`;
        let bar = '', left, right;
        if (j.status === 'running') {
            const ind = !(j.percent > 0);
            bar = `<div class="bar${ind ? ' ind' : ''}"><i style="width:${ind ? 35 : j.percent}%"></i></div>`;
            left = esc(j.message || 'Transcription…');
            right = j.etaSec ? `reste ${minLabel(j.etaSec)}` : chip(j.engine);
        } else if (j.status === 'queued') { left = `En attente · position ${j.position}`; right = chip(j.engine); }
        else if (j.status === 'done') { left = 'Terminé'; right = `<a class="btn3" href="/view/${encodeURIComponent(j.id)}">Ouvrir</a>`; }
        else { left = `<span class="danger">Erreur : ${esc(String(j.error || 'échec').slice(0, 80))}</span>`; right = `<a class="btn3" href="/view/${encodeURIComponent(j.id)}">Voir</a>`; }
        return `<div class="q"><div class="qh"><b class="ell" title="${esc(name)}">${esc(name)}</b><span class="hint" style="white-space:nowrap">${j.audioSec ? AT.duration(j.audioSec) : ''}</span></div>${bar}<div class="ql"><span>${left}</span><span>${right}</span></div></div>`;
    }
    function uploadRow(u) {
        const bar = u.state === 'upload' ? `<div class="bar up"><i style="width:${u.pct}%"></i></div>` : '';
        const left = u.state === 'upload' ? `Envoi ${Math.round(u.pct)} %` : u.state === 'wait' ? 'En attente d’envoi' : u.state === 'sent' ? 'Envoyé, entrée dans la file…' : `<span class="danger">Envoi échoué : ${esc(u.error)}</span>`;
        return `<div class="q"><div class="qh"><b class="ell" title="${esc(u.name)}">${esc(u.name)}</b></div>${bar}<div class="ql"><span>${left}</span><span>${u.state === 'error' ? '' : chip(u.engine)}</span></div></div>`;
    }
    function renderQueue() {
        const jobIds = new Set(jobs.map(j => j.id));
        const ups = uploads.filter(u => u.state === 'wait' || u.state === 'upload' || u.state === 'error' || (u.state === 'sent' && !jobIds.has(u.id) && Date.now() - u.at < 15000));
        const running = jobs.filter(j => j.status === 'running').length + uploads.filter(u => u.state === 'upload').length;
        const waiting = jobs.filter(j => j.status === 'queued').length + uploads.filter(u => u.state === 'wait').length;
        $('queueTitle').textContent = (running || waiting) ? `File d’attente · ${running} en cours, ${waiting} en attente` : 'File d’attente';
        $('queue').innerHTML = (ups.length || jobs.length) ? ups.map(uploadRow).join('') + jobs.map(jobRow).join('') : '<p style="color:var(--soft);margin:6px 0">Rien en cours.</p>';
        const note = $('queueNote');
        if (uploads.some(u => u.state === 'wait' || u.state === 'upload')) { note.className = 'note warn'; note.textContent = 'Gardez cette page ouverte jusqu’à la fin de l’envoi.'; note.hidden = false; }
        else if (jobs.some(j => j.status === 'running' || j.status === 'queued')) { note.className = 'note info'; note.textContent = 'Vous pouvez fermer cette page : la transcription continue.'; note.hidden = false; }
        else note.hidden = true;
    }

    async function addRecent(id) {
        try {
            const html = await (await fetch(`/history/rows?plain=1&ids=${encodeURIComponent(id)}`)).text();
            if (!html.trim()) return;
            let box = document.querySelector('.recent');
            if (!box) { const empty = document.querySelector('.pan > p.empty'); if (!empty) return; box = document.createElement('div'); box.className = 'recent'; empty.replaceWith(box); }
            box.querySelector(`[data-id="${CSS.escape(id)}"]`)?.remove();
            box.insertAdjacentHTML('afterbegin', html);
            while (box.children.length > 5) box.lastElementChild.remove();
        } catch (_) { /* la liste se mettra à jour au prochain chargement */ }
    }

    AT.onJobs(d => {
        jobs = d.jobs;
        for (const j of jobs) {
            const before = seenStatus.get(j.id);
            if (before && before !== j.status) {
                if (j.status === 'done') { AT.toast(`« ${j.file || 'Transcription'} » est prête`, { href: `/view/${encodeURIComponent(j.id)}`, linkText: 'Ouvrir' }); addRecent(j.id); }
                if (j.status === 'error') AT.toast(`« ${j.file || 'Transcription'} » n’a pas pu être transcrite`, { href: `/view/${encodeURIComponent(j.id)}`, linkText: 'Voir', bad: true });
            }
            seenStatus.set(j.id, j.status);
        }
        renderQueue();
    });
    renderQueue();
})();
