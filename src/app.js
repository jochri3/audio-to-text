// Load environment variables first
require('dotenv').config();

const express = require('express');
const nunjucks = require('nunjucks');
const path = require('path');
const detectPort = require('detect-port');
const fs = require('fs-extra');

// Import routes
const uploadRouter = require('./routes/upload');
const transcriptionRouter = require('./routes/transcription');
const historyRouter = require('./routes/history');
const exportRouter = require('./routes/export');
const whisperRouter = require('./routes/whisper');
const llmRouter = require('./routes/llm');
const jobsRouter = require('./routes/jobs');
const jobRegistry = require('./services/jobRegistry');
const consoleDashboard = require('./services/consoleDashboard');
const { fmtDuration, fmtElapsed, parseDbTimestamp } = require('./utils/format');
const viewModel = require('./utils/viewModel');
const pricing = require('./config/pricing');
const whisperProvider = require('./services/whisperProvider');
const textProvider = require('./services/textProvider');

// Import database
const database = require('./models/database');

class AudioTranscriptionApp {
    constructor() {
        this.app = express();
        this.port = null;
        this.init();
    }

    async init() {
        this.setupExpress();
        this.setupNunjucks();
        this.setupRoutes();
        this.setupErrorHandling();
        await this.startServer();
    }

    setupExpress() {
        // Middleware
        // Seules les pages de l'app peuvent modifier quelque chose : une requête venue d'un autre site (formulaire ou
        // script d'une page web visitée) est refusée, car elle pourrait lancer une action payante ou supprimer.
        this.app.use((req, res, next) => {
            if (req.method === 'GET' || req.method === 'HEAD' || !req.headers.origin) return next();
            let host = null;
            try { host = new URL(req.headers.origin).host; } catch (_) { /* origine illisible */ }
            // Host doit être l'ordinateur lui-même ou une adresse IP : un nom de domaine piégé qui pointe vers ce Mac
            // (« DNS rebinding ») enverrait sinon un Origin égal à son propre Host.
            const name = String(req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
            const trusted = name === 'localhost' || /^\d{1,3}(\.\d{1,3}){3}$/.test(name) || name.includes(':');
            if (host && host === req.headers.host && trusted) return next();
            res.status(403).json({ success: false, error: 'Requête refusée : elle ne vient pas de l’app.' });
        });
        this.app.use(express.json({ limit: '100mb' }));

        // Static files
        this.app.use('/static', express.static(path.join(__dirname, 'public')));
        this.app.use('/uploads', express.static(path.join(__dirname, 'public/uploads')));

        // Ensure upload directory exists
        fs.ensureDirSync(path.join(__dirname, 'public/uploads'));
    }

    setupNunjucks() {
        // Configure Nunjucks
        const env = nunjucks.configure(path.join(__dirname, '../templates'), {
            autoescape: true,
            express: this.app,
            watch: true
        });

        // Add custom filters
        env.addFilter('duration', fmtDuration);   // 2700 → "45 min"
        env.addFilter('elapsed', fmtElapsed);     // 436  → "7 min 16"
        env.addFilter('num', n => Number(n || 0).toLocaleString('fr-FR').replace(/[\u202f\u00a0]/g, '\u00a0'));   // 35059 → "35 059"
        env.addFilter('date', function (date, format) {
            const d = parseDbTimestamp(date);     // database timestamps are UTC
            if (format === 'd/m/Y à H:i' || format === 'd/m/Y H:i') {
                return d.toLocaleDateString('fr-FR', {
                    day: '2-digit',
                    month: '2-digit',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit'
                });
            }
            return d.toLocaleDateString('fr-FR');
        });

        this.app.set('view engine', 'njk');
    }

    setupRoutes() {
        // API
        this.app.use('/api/upload', uploadRouter);
        this.app.use('/api/transcription', transcriptionRouter);
        this.app.use('/api/history', historyRouter);
        this.app.use('/api/export', exportRouter);
        this.app.use('/api/whisper', whisperRouter);
        this.app.use('/api/llm', llmRouter);
        this.app.use('/api/jobs', jobsRouter);

        // Pages : le compteur du menu « Historique » sur chacune
        this.app.use(async (req, res, next) => {
            if (req.method === 'GET') {
                try { res.locals.totalCount = await database.countTranscriptions(); } catch (_) { res.locals.totalCount = ''; }
            }
            next();
        });

        // Transcrire
        this.app.get('/', async (req, res, next) => {
            try {
                const settings = await whisperProvider.getSettings();
                const apiModel = whisperProvider.getAvailableApiModels().find(m => m.id === settings.apiModel);
                const all = await database.listTranscriptions();
                const local = await whisperProvider.checkLocalAvailability(settings.model).catch(() => ({ available: false }));
                res.render('index.njk', {
                    title: 'Transcrire · Audio-to-Text',
                    page: 'transcrire',
                    recent: all.filter(t => t.status === 'completed' && !t.archived_at).slice(0, 5).map(t => viewModel.historyRow(t)),
                    boot: {
                        pricing: pricing.publicTable(settings.apiModel),
                        apiModelName: apiModel ? apiModel.name : settings.apiModel,
                        localModel: settings.model,
                        localReady: !!local.available,
                        openaiKey: !!process.env.OPENAI_API_KEY,
                        speed: { local: await database.measuredSpeed('local'), api: await database.measuredSpeed('api') },
                        maxBytes: parseInt(process.env.MAX_UPLOAD_MB || '5120', 10) * 1024 * 1024,
                    },
                });
            } catch (error) { next(error); }
        });

        // Historique
        this.app.get('/history', async (req, res, next) => {
            try {
                const all = await database.listTranscriptions();
                const rows = all.map(t => viewModel.historyRow(t));
                const live = rows.filter(r => !r.archived);
                const counts = {
                    all: live.length,
                    run: live.filter(r => r.state === 'run' || r.state === 'wait').length,
                    redo: live.filter(r => r.state === 'error' || r.state === 'interrupted').length,
                    paid: live.filter(r => r.paid).length,
                    arch: rows.length - live.length,
                };
                res.render('history.njk', { title: 'Historique · Audio-to-Text', page: 'historique', groups: viewModel.groupRows(all), counts });
            } catch (error) { next(error); }
        });

        // Lignes de l'historique en HTML, depuis le même gabarit que la page : ?ids=12,15 (mise à jour sur place)
        // ou ?q=texte (recherche, rendue avec ses groupes)
        this.app.get('/history/rows', async (req, res) => {
            try {
                const ids = String(req.query.ids || '').split(',').map(x => parseInt(x, 10)).filter(Number.isInteger).slice(0, 200);
                const search = typeof req.query.q === 'string' && req.query.q.trim() ? req.query.q.trim().slice(0, 200) : null;
                if (ids.length) {
                    const list = await database.listTranscriptions({ ids });
                    return res.render('partials/history-rows.njk', { rows: list.map(t => viewModel.historyRow(t)), plain: req.query.plain === '1' });
                }
                const list = await database.listTranscriptions(search ? { search } : {});
                res.render('partials/history-groups.njk', { groups: viewModel.groupRows(list), q: search });
            } catch (error) {
                console.error('Error rendering history rows:', error);
                res.status(500).type('html').send('');
            }
        });

        // Fiche d'une transcription
        this.app.get('/view/:id', async (req, res, next) => {
            try {
                const t = await database.getTranscriptionById(req.params.id);
                if (!t) return res.status(404).render('404.njk', { title: 'Introuvable', message: 'Cette transcription n’existe pas ou a été supprimée.' });
                let provider = 'openai';
                try { provider = (await textProvider.getService()).provider; } catch (_) { /* garde openai */ }
                const fileExists = !!(t.file_path && fs.existsSync(t.file_path));
                const { apiModel } = await whisperProvider.getSettings();
                const vm = viewModel.transcriptionPage(t, { provider, fileExists, apiModel });
                const row = viewModel.historyRow(t);
                const sizeLabel = t.file_size ? `${(t.file_size / 1024 / 1024).toFixed(1).replace('.', ',')} Mo` : null;
                res.render('view.njk', {
                    boot: {
                        id: String(t.id), name: t.original_filename, state: row.state, archived: !!t.archived_at,
                        versions: vm.versions, defaultVersion: vm.defaultVersion,
                        has: { correct: !!t.corrected_transcription, report: !!vm.report, speakers: !!t.diarization },
                        costs: vm.costs, fmt: vm.fmt, confirmAbove: vm.confirmAbove, providerName: vm.providerName, sizeLabel,
                    },
                    title: `${t.original_filename} · Audio-to-Text`,
                    page: 'fiche',
                    t,
                    row, vm, sizeLabel,
                    openaiKey: !!process.env.OPENAI_API_KEY,
                    createdLabel: parseDbTimestamp(t.created_at).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' }),
                });
            } catch (error) { next(error); }
        });

        // Réglages
        this.app.get('/reglages', async (req, res, next) => {
            try {
                const settings = await whisperProvider.getSettings();
                const local = await whisperProvider.checkLocalAvailability(settings.model).catch(() => ({ available: false }));
                const uploads = path.join(__dirname, 'public/uploads');
                let bytes = 0, files = 0;
                for (const name of await fs.readdir(uploads).catch(() => [])) {
                    const st = await fs.stat(path.join(uploads, name)).catch(() => null);
                    if (st && st.isFile() && !name.startsWith('.')) { bytes += st.size; files++; }
                }
                const gb = bytes / 1024 ** 3;
                const speedLocal = await database.measuredSpeed('local');
                res.render('reglages.njk', {
                    title: 'Réglages · Audio-to-Text',
                    page: 'reglages',
                    settings,
                    localModels: whisperProvider.getAvailableModels(),
                    localReady: !!local.available,
                    localError: local.available ? null : (local.error || 'moteur introuvable'),
                    apiModels: whisperProvider.getAvailableApiModels().map(m => ({ ...m, perHour: pricing.TRANSCRIPTION_PER_MIN[m.id] !== undefined ? pricing.formatCost(pricing.TRANSCRIPTION_PER_MIN[m.id] * 60) : null })),
                    provider: await textProvider.getProvider(),
                    keys: { openai: !!process.env.OPENAI_API_KEY, anthropic: !!process.env.ANTHROPIC_API_KEY },
                    storage: { files, label: gb >= 1 ? `${gb.toFixed(1).replace('.', ',')} Go` : `${Math.round(bytes / 1024 ** 2)} Mo` },
                    speedLocal: speedLocal ? `≈ ${Math.round(speedLocal)} × plus vite que la durée` : null,
                    pricingDate: pricing.PRICING_DATE,
                });
            } catch (error) { next(error); }
        });
    }

    setupErrorHandling() {
        // 404 handler
        this.app.use((req, res) => {
            if (req.path.startsWith('/api/')) return res.status(404).json({ success: false, error: 'Adresse inconnue' });
            res.status(404).render('404.njk', { title: 'Page introuvable', message: 'Cette page n’existe pas.' });
        });

        // Error handler
        this.app.use((err, req, res, next) => {
            console.error('Application error:', err);
            if (req.path.startsWith('/api/')) return res.status(500).json({ success: false, error: 'Erreur du serveur' });
            res.status(500).render('500.njk', { title: 'Erreur', message: 'Une erreur est survenue. Réessayez dans un instant.' });
        });

        // Graceful shutdown
        process.on('SIGINT', () => {
            console.log('\\nShutting down gracefully...');
            database.close();
            process.exit(0);
        });

        process.on('SIGTERM', () => {
            console.log('\\nShutting down gracefully...');
            database.close();
            process.exit(0);
        });
    }

    async startServer() {
        try {
            // Anything left "in progress" by a previous process can no longer finish: offer Retry instead of a
            // spinner that never ends. Only the web server does this (scripts/tests share the database).
            const interrupted = await database.markInterruptedJobs();
            if (interrupted) console.log(`↺ ${interrupted} transcription(s) interrompue(s) par l'arrêt précédent : bouton Réessayer disponible dans l'historique`);
            // One table in the console instead of a log line per progress update
            consoleDashboard.attach(jobRegistry);

            // Use port range [9000,9999] for this application
            const PORT_RANGE_START = 9000;
            const PORT_RANGE_END = 9999;

            // Check for environment variable first
            let preferredPort = process.env.PORT ? parseInt(process.env.PORT) : PORT_RANGE_START;

            // Ensure preferred port is within our range
            if (preferredPort < PORT_RANGE_START || preferredPort > PORT_RANGE_END) {
                preferredPort = PORT_RANGE_START;
            }

            // Detect available port within our range
            this.port = await detectPort(preferredPort);

            // If detected port is outside our range, find one within range
            if (this.port < PORT_RANGE_START || this.port > PORT_RANGE_END) {
                for (let port = PORT_RANGE_START; port <= PORT_RANGE_END; port++) {
                    try {
                        const availablePort = await detectPort(port);
                        if (availablePort === port) {
                            this.port = port;
                            break;
                        }
                    } catch (error) {
                        continue;
                    }
                }

                // If no port found in range, throw error
                if (this.port < PORT_RANGE_START || this.port > PORT_RANGE_END) {
                    throw new Error(`No available ports in range [${PORT_RANGE_START},${PORT_RANGE_END}]`);
                }
            }

            // Ce Mac seulement : aucun autre appareil du réseau ne peut appeler l'app (décision du 2026-12-06)
            const server = this.app.listen(this.port, '127.0.0.1', () => {
                console.log('🎵 Audio Transcription App is running!');
                console.log(`📱 Open your browser and navigate to: http://localhost:${this.port}`);
                console.log('\\n💡 Press Ctrl+C to stop the server');
            });
            // Multi-GB uploads: Node's default 5-minute request timeout would cut a slow upload (e.g. over Wi-Fi)
            server.requestTimeout = 60 * 60 * 1000;
        } catch (error) {
            console.error('Failed to start server:', error);
            process.exit(1);
        }
    }
}

// Start the application
new AudioTranscriptionApp();
