// Audio-to-Text — script commun à toutes les pages (look Atelier).
// Notifications, fenêtres de confirmation, et une seule interrogation de /api/jobs partagée par les pages
// (pastille « travail payant en cours » du menu, file d'attente, lignes vivantes).
(function () {
    const AT = window.AT = {};

    AT.esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    AT.duration = sec => {
        if (sec === null || sec === undefined || Number.isNaN(+sec)) return '—';
        const s = Math.max(0, Math.round(+sec));
        if (s < 60) return `${s} s`;
        const m = Math.round(s / 60);
        return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
    };
    AT.clock = sec => {
        const s = Math.max(0, Math.round(sec || 0)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
        return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
    };
    AT.cost = v => (v === null || v === undefined) ? 'payant, montant non estimé' : v < 0.01 ? 'moins de 0,01 $' : `≈ ${v.toFixed(2).replace('.', ',')} $`;

    // ---------- notification ----------
    let toastTimer;
    // action : { label, run } → un bouton (ex. « Annuler ») ; la notification reste alors 7 s.
    AT.toast = (text, { href, linkText, bad, action } = {}) => {
        let el = document.getElementById('toast');
        if (!el) { el = document.createElement('div'); el.id = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
        el.className = `toast${bad ? ' bad' : ''}`;
        el.textContent = text;
        if (href) { const a = document.createElement('a'); a.href = href; a.textContent = linkText || 'Ouvrir'; el.appendChild(a); }
        if (action) {
            const b = document.createElement('button'); b.type = 'button'; b.textContent = action.label;
            b.addEventListener('click', () => { el.hidden = true; clearTimeout(toastTimer); action.run(); });
            el.appendChild(b);
        }
        el.hidden = false;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { el.hidden = true; }, bad || action ? 7000 : 4500);
    };
    AT.hideToast = () => { const el = document.getElementById('toast'); if (el) el.hidden = true; clearTimeout(toastTimer); };

    // Taille lisible : 820 Mo, 1,2 Go
    AT.size = bytes => {
        const mb = (bytes || 0) / (1024 * 1024);
        if (mb >= 1024) return `${(mb / 1024).toFixed(1).replace('.', ',')} Go`;
        if (mb > 0 && mb < 1) return `${mb.toFixed(1).replace('.', ',')} Mo`;
        return `${Math.round(mb)} Mo`;
    };
    // Compteur « Historique » du menu
    AT.setTotal = n => { const em = document.querySelector('.nav[href="/history"] em'); if (em && Number.isInteger(n)) em.textContent = n; };

    // ---------- fenêtre ----------
    // AT.modal({ title, text, actions: [{ label, value, kind: 'primary'|'secondary'|'danger' }] }) → Promise<value|null>
    AT.modal = ({ title, text, actions }) => new Promise(resolve => {
        const veil = document.createElement('div');
        veil.className = 'veil';
        const box = document.createElement('div');
        box.className = 'modal'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true');
        const h = document.createElement('h3'); h.id = 'modalTitle'; h.textContent = title; box.setAttribute('aria-labelledby', 'modalTitle');
        const p = document.createElement('p'); p.textContent = text;
        const row = document.createElement('div'); row.className = 'mact';
        const close = v => { document.removeEventListener('keydown', onKey); veil.remove(); resolve(v); };
        const onKey = e => { if (e.key === 'Escape') close(null); };
        actions.forEach(a => {
            const b = document.createElement('button');
            b.type = 'button'; b.textContent = a.label;
            b.className = a.kind === 'primary' ? 'btn' : a.kind === 'danger' ? 'btn-danger' : 'btn2';
            b.addEventListener('click', () => close(a.value));
            row.appendChild(b);
        });
        box.append(h, p, row); veil.appendChild(box);
        veil.addEventListener('click', e => { if (e.target === veil) close(null); });
        document.addEventListener('keydown', onKey);
        document.body.appendChild(veil);
        (row.querySelector('.btn, .btn-danger') || row.lastChild).focus();
    });

    // ---------- POST JSON ----------
    AT.post = async (url, body) => {
        const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
        let data = {}; try { data = await r.json(); } catch (_) { /* réponse vide */ }
        return { status: r.status, ok: r.ok && data.success !== false, ...data };
    };

    // ---------- état du serveur, partagé ----------
    const listeners = [];
    AT.onJobs = fn => { listeners.push(fn); if (AT.lastJobs) fn(AT.lastJobs); };
    const KIND = { report: 'compte rendu', correct: 'correction', speakers: 'locuteurs' };
    function paintPaid(d) {
        const pill = document.getElementById('paidPill');
        if (!pill) return;
        const api = d.jobs.filter(j => j.engine === 'api' && (j.status === 'queued' || j.status === 'running'));
        if (!d.paid) { pill.hidden = true; return; }
        const parts = [];
        if (api.length) parts.push(`${api.length} fichier${api.length > 1 ? 's' : ''} chez OpenAI`);
        d.ai.forEach(a => parts.push(`${KIND[a.kind] || a.kind}${a.cost !== null && a.cost !== undefined ? ` · ${AT.cost(a.cost)}` : ''}`));
        document.getElementById('paidText').textContent = parts.join(' · ');
        pill.hidden = false;
    }
    async function poll() {
        let busy = false;
        try {
            const d = await (await fetch('/api/jobs')).json();
            if (d && d.success) {
                AT.lastJobs = d;
                busy = d.active > 0 || d.ai.length > 0;
                paintPaid(d);
                listeners.forEach(fn => { try { fn(d); } catch (e) { console.error(e); } });
            }
        } catch (_) { /* serveur qui redémarre : on réessaie */ }
        setTimeout(poll, busy ? 2000 : 6000);
    }
    poll();
})();
