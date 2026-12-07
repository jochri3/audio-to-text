const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const { withResolvedPath } = require('../utils/filePaths');

class Database {
    constructor() {
        this.db = null;
        // Resolves once the schema is fully migrated (new columns present, stale jobs flagged, file names repaired)
        this.ready = new Promise(resolve => { this._resolveReady = resolve; });
        this.initDatabase();
    }

    initDatabase() {
        const dbPath = path.join(__dirname, '../../data', 'transcriptions.db');

        // Ensure data directory exists
        const fs = require('fs-extra');
        fs.ensureDirSync(path.dirname(dbPath));

        this.db = new sqlite3.Database(dbPath, (err) => {
            if (err) {
                console.error('Error opening database:', err.message);
            } else {
                console.log('Connected to SQLite database');
                this.createTables();
            }
        });
    }

    runQuery(method, sql, params = []) {
        return new Promise((resolve, reject) => {
            this.db[method](sql, params, function (err, result) {
                if (err) {
                    reject(err);
                } else {
                    resolve(method === 'run' ? { id: this.lastID, changes: this.changes } : result);
                }
            });
        });
    }

    createTables() {
        // Create tables in order due to foreign key dependencies
        this.db.serialize(() => {
            // Create contexts table first
            this.db.run(`
                CREATE TABLE IF NOT EXISTS contexts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    description TEXT,
                    text_content TEXT,
                    usage_count INTEGER DEFAULT 0,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
                )
            `, (err) => {
                if (err) {
                    console.error('Error creating contexts table:', err.message);
                } else {
                    console.log('Contexts table ready');
                }
            });

            // Create context_documents table
            this.db.run(`
                CREATE TABLE IF NOT EXISTS context_documents (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    context_id INTEGER NOT NULL,
                    filename TEXT NOT NULL,
                    original_filename TEXT NOT NULL,
                    file_path TEXT NOT NULL,
                    file_type TEXT NOT NULL,
                    file_size INTEGER,
                    extracted_text TEXT,
                    extraction_status TEXT DEFAULT 'pending',
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    FOREIGN KEY (context_id) REFERENCES contexts(id) ON DELETE CASCADE
                )
            `, (err) => {
                if (err) {
                    console.error('Error creating context_documents table:', err.message);
                } else {
                    console.log('Context documents table ready');
                }
            });

            // Check if transcriptions table exists and needs migration
            this.db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='transcriptions'", (err, row) => {
                if (err) {
                    console.error('Error checking transcriptions table:', err);
                    return;
                }

                if (row) {
                    // Table exists, check if it needs migration
                    this.migrateTranscriptionsTable();
                } else {
                    // Create new table
                    this.createTranscriptionsTable();
                }
                // Queued after the statements above (same connection, serialized): job-tracking columns + startup repairs
                this.finishStartup();
            });
        });
    }

    createTranscriptionsTable() {
        this.db.run(`
            CREATE TABLE transcriptions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                filename TEXT NOT NULL,
                original_filename TEXT NOT NULL,
                file_path TEXT NOT NULL,
                file_size INTEGER,
                duration REAL,
                transcription TEXT,
                raw_transcription TEXT,
                corrected_transcription TEXT,
                diarization TEXT,
                language TEXT,
                organized_content TEXT,
                summary TEXT,
                synthesis TEXT,
                key_points TEXT,
                action_items TEXT,
                status TEXT DEFAULT 'pending',
                context_id INTEGER,
                custom_context_text TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (context_id) REFERENCES contexts(id)
            )
        `, (err) => {
            if (err) {
                console.error('Error creating transcriptions table:', err.message);
            } else {
                console.log('Transcriptions table created');
            }
        });
    }

    migrateTranscriptionsTable() {
        // Check if columns exist
        this.db.all("PRAGMA table_info(transcriptions)", (err, columns) => {
            if (err) {
                console.error('Error checking transcriptions table structure:', err);
                return;
            }

            const columnNames = columns.map(col => col.name);
            const needsContextId = !columnNames.includes('context_id');
            const needsCustomContextText = !columnNames.includes('custom_context_text');
            const needsRawTranscription = !columnNames.includes('raw_transcription');
            const needsLanguage = !columnNames.includes('language');
            const needsSynthesis = !columnNames.includes('synthesis');
            const needsCorrected = !columnNames.includes('corrected_transcription');
            const needsDiarization = !columnNames.includes('diarization');

            if (needsContextId || needsCustomContextText || needsRawTranscription || needsLanguage || needsSynthesis || needsCorrected || needsDiarization) {
                console.log('Migrating transcriptions table to add missing columns...');

                this.db.serialize(() => {
                    if (needsContextId) {
                        this.db.run("ALTER TABLE transcriptions ADD COLUMN context_id INTEGER", (err) => {
                            if (err) {
                                console.error('Error adding context_id column:', err.message);
                            } else {
                                console.log('Added context_id column to transcriptions table');
                            }
                        });
                    }

                    if (needsCustomContextText) {
                        this.db.run("ALTER TABLE transcriptions ADD COLUMN custom_context_text TEXT", (err) => {
                            if (err) {
                                console.error('Error adding custom_context_text column:', err.message);
                            } else {
                                console.log('Added custom_context_text column to transcriptions table');
                            }
                        });
                    }

                    if (needsRawTranscription) {
                        this.db.run("ALTER TABLE transcriptions ADD COLUMN raw_transcription TEXT", (err) => {
                            if (err) {
                                console.error('Error adding raw_transcription column:', err.message);
                            } else {
                                console.log('Added raw_transcription column to transcriptions table');
                            }
                        });
                    }

                    if (needsLanguage) {
                        this.db.run("ALTER TABLE transcriptions ADD COLUMN language TEXT", (err) => {
                            if (err) {
                                console.error('Error adding language column:', err.message);
                            } else {
                                console.log('Added language column to transcriptions table');
                            }
                        });
                    }

                    if (needsSynthesis) {
                        this.db.run("ALTER TABLE transcriptions ADD COLUMN synthesis TEXT", (err) => {
                            if (err) {
                                console.error('Error adding synthesis column:', err.message);
                            } else {
                                console.log('Added synthesis column to transcriptions table');
                            }
                        });
                    }

                    if (needsCorrected) {
                        this.db.run("ALTER TABLE transcriptions ADD COLUMN corrected_transcription TEXT", (err) => {
                            if (err) {
                                console.error('Error adding corrected_transcription column:', err.message);
                            } else {
                                console.log('Added corrected_transcription column to transcriptions table');
                            }
                        });
                    }

                    if (needsDiarization) {
                        this.db.run("ALTER TABLE transcriptions ADD COLUMN diarization TEXT", (err) => {
                            if (err) {
                                console.error('Error adding diarization column:', err.message);
                            } else {
                                console.log('Added diarization column to transcriptions table');
                            }
                        });
                    }
                });
            } else {
                console.log('Transcriptions table is up to date');
            }
        });
    }

    /**
     * Job-tracking columns (added 2026-11): which engine/model produced the text, when the work really started and
     * ended, how long it took, and WHY it failed. Then one idempotent repair: upload names that were stored
     * latin1-decoded ("Reì union") are re-decoded. Safe from any process (scripts and tests import this module too).
     */
    finishStartup() {
        const wanted = { engine: 'TEXT', model: 'TEXT', started_at: 'DATETIME', completed_at: 'DATETIME', processing_seconds: 'REAL', error_message: 'TEXT',
            // refonte B (2026-12-06) : compte rendu unique, état de la version corrigée (complète ou non)
            report: 'TEXT', report_meta: 'TEXT', corrected_meta: 'TEXT',
            // historique (2026-12-06) : rangée à part sans être effacée
            archived_at: 'DATETIME' };
        const done = () => { if (this._resolveReady) { this._resolveReady(); this._resolveReady = null; } };
        // let the PRAGMA-driven legacy migration issue its ALTERs first
        setImmediate(() => this.db.all('PRAGMA table_info(transcriptions)', (err, columns) => {
            if (err) { console.error('Error reading transcriptions structure:', err.message); return done(); }
            const have = new Set(columns.map(c => c.name));
            const missing = Object.entries(wanted).filter(([name]) => !have.has(name));
            this.db.serialize(() => {
                for (const [name, type] of missing) {
                    this.db.run(`ALTER TABLE transcriptions ADD COLUMN ${name} ${type}`, e => {
                        if (e) console.error(`Error adding ${name} column:`, e.message); else console.log(`Added ${name} column to transcriptions table`);
                    });
                }
                this.db.all('SELECT id, original_filename FROM transcriptions', (e, rows) => {
                    if (e || !rows) return done();
                    const { decodeUploadName } = require('../utils/filenames');
                    const fixes = rows.map(r => ({ id: r.id, name: decodeUploadName(r.original_filename) })).filter((f, i) => f.name !== rows[i].original_filename);
                    if (!fixes.length) return done();
                    this.db.serialize(() => {
                        for (const f of fixes) this.db.run('UPDATE transcriptions SET original_filename = ? WHERE id = ?', [f.name, f.id]);
                        this.db.run('SELECT 1', () => { console.log(`${fixes.length} nom(s) de fichier réparé(s) (accents)`); done(); });
                    });
                });
            });
        }));
    }

    /**
     * Rows left 'transcribing'/'pending' by a previous server process can never finish: flag them 'interrupted' so the
     * UI offers Retry. Called ONLY by the web server at startup — never from scripts or tests, which may run while
     * the server is working.
     * @returns {Promise<number>} rows flagged
     */
    async markInterruptedJobs() {
        await this.ready;
        const r = await this.runQuery('run',
            `UPDATE transcriptions SET status = 'interrupted',
                error_message = 'Le serveur a redémarré pendant le traitement. Cliquez sur Réessayer.'
             WHERE status IN ('transcribing', 'organizing', 'pending', 'uploading')`);
        return r.changes || 0;
    }

    /** Nombre de transcriptions non archivées (compteur du menu). */
    async countTranscriptions() {
        const r = await this.runQuery('get', 'SELECT COUNT(*) AS n FROM transcriptions WHERE archived_at IS NULL');
        return r ? r.n : 0;
    }

    /**
     * Vitesse mesurée d'un moteur sur les transcriptions terminées : secondes d'audio par seconde de travail.
     * @returns {Promise<number|null>} null tant qu'aucune transcription ne permet de la mesurer
     */
    async measuredSpeed(engine) {
        const r = await this.runQuery('get',
            `SELECT SUM(duration) AS audio, SUM(processing_seconds) AS work FROM transcriptions
             WHERE engine = ? AND status = 'completed' AND duration > 0 AND processing_seconds > 0`, [engine]);
        return r && r.audio && r.work ? r.audio / r.work : null;
    }

    /**
     * Light rows for the history table: no full text (the table used to load every transcript — 14 MB — per page view).
     * @param {object} [o] { ids: number[] } or { search: string }
     */
    listTranscriptions({ ids = null, search = null } = {}) {
        const where = []; const params = [];
        if (ids && ids.length) { where.push(`id IN (${ids.map(() => '?').join(',')})`); params.push(...ids); }
        if (search) {
            where.push('(original_filename LIKE ? OR transcription LIKE ? OR corrected_transcription LIKE ? OR report LIKE ? OR organized_content LIKE ?)');
            params.push(...Array(5).fill(`%${search}%`));
        }
        return this.runQuery('all', `
            SELECT id, filename, original_filename, file_path, file_size, duration, status, language, created_at, updated_at,
                   engine, model, started_at, completed_at, processing_seconds, error_message, archived_at,
                   substr(coalesce(transcription, raw_transcription, ''), 1, 140) AS preview,
                   length(coalesce(transcription, raw_transcription, '')) AS chars,
                   (corrected_transcription IS NOT NULL AND corrected_transcription != '') AS has_corrected,
                   ((report IS NOT NULL AND report != '') OR (organized_content IS NOT NULL AND organized_content != '' AND organized_content NOT LIKE '%Organisation automatique non disponible%')
                     OR (synthesis IS NOT NULL AND synthesis != '') OR length(coalesce(summary, '')) > 500) AS has_report,
                   (organized_content IS NOT NULL AND organized_content != '') AS has_organized,
                   (synthesis IS NOT NULL AND synthesis != '') AS has_synthesis,
                   (diarization IS NOT NULL AND diarization != '') AS has_speakers
            FROM transcriptions
            ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
            ORDER BY created_at DESC, id DESC`, params).then(rows => withResolvedPath(rows));
    }

    // Insert new transcription record
    insertTranscription(data) {
        const stmt = `
            INSERT INTO transcriptions 
            (filename, original_filename, file_path, file_size, duration, status, context_id, custom_context_text)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `;

        return this.runQuery('run', stmt, [
            data.filename,
            data.original_filename,
            data.file_path,
            data.file_size,
            data.duration,
            'uploading',
            data.context_id || null,
            data.custom_context_text || null
        ]);
    }

    // Update transcription with results
    updateTranscription(id, data) {
        return new Promise((resolve, reject) => {
            const fields = [];
            const values = [];

            Object.keys(data).forEach(key => {
                if (data[key] !== undefined) {
                    fields.push(`${key} = ?`);
                    values.push(data[key]);
                }
            });

            fields.push('updated_at = CURRENT_TIMESTAMP');
            values.push(id);

            const stmt = `UPDATE transcriptions SET ${fields.join(', ')} WHERE id = ?`;

            this.db.run(stmt, values, function (err) {
                if (err) {
                    reject(err);
                } else {
                    resolve({ changes: this.changes });
                }
            });
        });
    }

    // Get all transcriptions
    getAllTranscriptions() {
        return this.runQuery('all', `
            SELECT * FROM transcriptions 
            ORDER BY created_at DESC
        `).then(rows => withResolvedPath(rows));
    }

    // Get transcription by ID
    getTranscriptionById(id) {
        return new Promise((resolve, reject) => {
            this.db.get(`
                SELECT * FROM transcriptions 
                WHERE id = ?
            `, [id], (err, row) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(withResolvedPath(row));   // projet déplacé : la copie est retrouvée dans le dossier actuel
                }
            });
        });
    }

    // Search transcriptions
    searchTranscriptions(query) {
        return new Promise((resolve, reject) => {
            this.db.all(`
                SELECT * FROM transcriptions 
                WHERE transcription LIKE ? OR organized_content LIKE ? OR original_filename LIKE ?
                ORDER BY created_at DESC
            `, [`%${query}%`, `%${query}%`, `%${query}%`], (err, rows) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(withResolvedPath(rows));
                }
            });
        });
    }

    // Delete transcription
    /** Archive (true) ou désarchive (false) des transcriptions. @returns {Promise<number>} lignes changées */
    async setArchived(ids, archived) {
        if (!ids.length) return 0;
        const r = await this.runQuery('run',
            `UPDATE transcriptions SET archived_at = ${archived ? 'CURRENT_TIMESTAMP' : 'NULL'}
             WHERE id IN (${ids.map(() => '?').join(',')}) AND archived_at IS ${archived ? 'NULL' : 'NOT NULL'}`, ids);
        return r.changes || 0;
    }

    /** Autres transcriptions qui pointent vers la même copie audio (même nom de fichier). */
    async countOtherUsers(id, fileName) {
        const r = await this.runQuery('get',
            `SELECT COUNT(*) AS n FROM transcriptions WHERE id != ? AND (file_path = ? OR file_path LIKE ? ESCAPE '\\')`,
            [id, fileName, '%/' + fileName.replace(/[\\%_]/g, c => '\\' + c)]);
        return r ? r.n : 0;
    }

    deleteTranscription(id) {
        return new Promise((resolve, reject) => {
            this.db.run(`DELETE FROM transcriptions WHERE id = ?`, [id], function (err) {
                if (err) {
                    reject(err);
                } else {
                    resolve({ changes: this.changes });
                }
            });
        });
    }

    // Context management methods

    // Insert new context
    insertContext(data) {
        return new Promise((resolve, reject) => {
            const stmt = `
                INSERT INTO contexts 
                (name, description, text_content)
                VALUES (?, ?, ?)
            `;

            this.db.run(stmt, [
                data.name,
                data.description || null,
                data.text_content || null
            ], function (err) {
                if (err) {
                    reject(err);
                } else {
                    resolve({ id: this.lastID });
                }
            });
        });
    }

    // Get all contexts
    getAllContexts() {
        return new Promise((resolve, reject) => {
            this.db.all(`
                SELECT c.*, COUNT(cd.id) as document_count
                FROM contexts c
                LEFT JOIN context_documents cd ON c.id = cd.context_id
                GROUP BY c.id
                ORDER BY c.updated_at DESC
            `, (err, rows) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(rows);
                }
            });
        });
    }

    // Get context by ID with documents
    getContextById(id) {
        return new Promise((resolve, reject) => {
            this.db.get(`
                SELECT * FROM contexts WHERE id = ?
            `, [id], (err, context) => {
                if (err) {
                    reject(err);
                } else if (!context) {
                    resolve(null);
                } else {
                    // Get associated documents
                    this.db.all(`
                        SELECT * FROM context_documents WHERE context_id = ?
                    `, [id], (err, documents) => {
                        if (err) {
                            reject(err);
                        } else {
                            context.documents = documents;
                            resolve(context);
                        }
                    });
                }
            });
        });
    }

    // Update context
    updateContext(id, data) {
        return new Promise((resolve, reject) => {
            const fields = [];
            const values = [];

            Object.keys(data).forEach(key => {
                if (data[key] !== undefined) {
                    fields.push(`${key} = ?`);
                    values.push(data[key]);
                }
            });

            fields.push('updated_at = CURRENT_TIMESTAMP');
            values.push(id);

            const stmt = `UPDATE contexts SET ${fields.join(', ')} WHERE id = ?`;

            this.db.run(stmt, values, function (err) {
                if (err) {
                    reject(err);
                } else {
                    resolve({ changes: this.changes });
                }
            });
        });
    }

    // Delete context
    deleteContext(id) {
        return new Promise((resolve, reject) => {
            this.db.run(`DELETE FROM contexts WHERE id = ?`, [id], function (err) {
                if (err) {
                    reject(err);
                } else {
                    resolve({ changes: this.changes });
                }
            });
        });
    }

    // Increment context usage count
    incrementContextUsage(id) {
        return new Promise((resolve, reject) => {
            this.db.run(`
                UPDATE contexts 
                SET usage_count = usage_count + 1, updated_at = CURRENT_TIMESTAMP 
                WHERE id = ?
            `, [id], function (err) {
                if (err) {
                    reject(err);
                } else {
                    resolve({ changes: this.changes });
                }
            });
        });
    }

    // Context document methods

    // Insert context document
    insertContextDocument(data) {
        return new Promise((resolve, reject) => {
            const stmt = `
                INSERT INTO context_documents 
                (context_id, filename, original_filename, file_path, file_type, file_size, extracted_text, extraction_status)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `;

            this.db.run(stmt, [
                data.context_id,
                data.filename,
                data.original_filename,
                data.file_path,
                data.file_type,
                data.file_size,
                data.extracted_text || null,
                data.extraction_status || 'pending'
            ], function (err) {
                if (err) {
                    reject(err);
                } else {
                    resolve({ id: this.lastID });
                }
            });
        });
    }

    // Update context document
    updateContextDocument(id, data) {
        return new Promise((resolve, reject) => {
            const fields = [];
            const values = [];

            Object.keys(data).forEach(key => {
                if (data[key] !== undefined) {
                    fields.push(`${key} = ?`);
                    values.push(data[key]);
                }
            });

            values.push(id);

            const stmt = `UPDATE context_documents SET ${fields.join(', ')} WHERE id = ?`;

            this.db.run(stmt, values, function (err) {
                if (err) {
                    reject(err);
                } else {
                    resolve({ changes: this.changes });
                }
            });
        });
    }

    // Get context documents by context ID
    getContextDocuments(contextId) {
        return new Promise((resolve, reject) => {
            this.db.all(`
                SELECT * FROM context_documents 
                WHERE context_id = ?
                ORDER BY created_at ASC
            `, [contextId], (err, rows) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(rows);
                }
            });
        });
    }

    // Delete context document
    deleteContextDocument(id) {
        return new Promise((resolve, reject) => {
            this.db.run(`DELETE FROM context_documents WHERE id = ?`, [id], function (err) {
                if (err) {
                    reject(err);
                } else {
                    resolve({ changes: this.changes });
                }
            });
        });
    }

    // Settings methods for user preferences

    /**
     * Get a setting value by key
     * @param {string} key - Setting key
     * @returns {Promise<string|null>} - Setting value or null
     */
    getSetting(key) {
        return new Promise((resolve, reject) => {
            // First ensure the settings table exists
            this.db.run(`
                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT,
                    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
                )
            `, (err) => {
                if (err) {
                    reject(err);
                    return;
                }

                this.db.get(
                    'SELECT value FROM settings WHERE key = ?',
                    [key],
                    (err, row) => {
                        if (err) {
                            reject(err);
                        } else {
                            resolve(row ? row.value : null);
                        }
                    }
                );
            });
        });
    }

    /**
     * Set a setting value
     * @param {string} key - Setting key
     * @param {string} value - Setting value
     * @returns {Promise<{changes: number}>}
     */
    setSetting(key, value) {
        return new Promise((resolve, reject) => {
            // First ensure the settings table exists
            this.db.run(`
                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT,
                    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
                )
            `, (err) => {
                if (err) {
                    reject(err);
                    return;
                }

                this.db.run(
                    `INSERT OR REPLACE INTO settings (key, value, updated_at) 
                     VALUES (?, ?, CURRENT_TIMESTAMP)`,
                    [key, value],
                    function (err) {
                        if (err) {
                            reject(err);
                        } else {
                            resolve({ changes: this.changes });
                        }
                    }
                );
            });
        });
    }

    /**
     * Get all settings
     * @returns {Promise<Object>} - Object with key-value pairs
     */
    getAllSettings() {
        return new Promise((resolve, reject) => {
            // First ensure the settings table exists
            this.db.run(`
                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT,
                    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
                )
            `, (err) => {
                if (err) {
                    reject(err);
                    return;
                }

                this.db.all('SELECT key, value FROM settings', (err, rows) => {
                    if (err) {
                        reject(err);
                    } else {
                        const settings = {};
                        rows.forEach(row => {
                            settings[row.key] = row.value;
                        });
                        resolve(settings);
                    }
                });
            });
        });
    }

    close() {
        if (this.db) {
            this.db.close((err) => {
                if (err) {
                    console.error('Error closing database:', err.message);
                } else {
                    console.log('Database connection closed');
                }
            });
        }
    }
}

module.exports = new Database();