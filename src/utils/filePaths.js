/**
 * Copie audio d'une transcription : la base garde un chemin absolu. Si le projet a été déplacé, ce chemin n'existe
 * plus alors que le fichier est toujours dans le dossier des envois actuel : on l'y retrouve par son nom.
 * Lecture seule : la base n'est pas réécrite.
 */
const fs = require('fs');
const path = require('path');

const UPLOADS_DIR = path.join(__dirname, '../public/uploads');

/** @returns {string|null} le chemin qui existe, sinon le chemin enregistré tel quel */
function resolveUploadPath(stored, uploadsDir = UPLOADS_DIR) {
    if (!stored) return stored;
    if (fs.existsSync(stored)) return stored;
    const candidate = path.join(uploadsDir, path.basename(stored));
    return fs.existsSync(candidate) ? candidate : stored;
}

/** Applique resolveUploadPath au champ file_path d'une ligne (ou d'une liste de lignes). */
function withResolvedPath(rowOrRows, uploadsDir = UPLOADS_DIR) {
    const fix = r => (r && r.file_path ? { ...r, file_path: resolveUploadPath(r.file_path, uploadsDir) } : r);
    return Array.isArray(rowOrRows) ? rowOrRows.map(fix) : fix(rowOrRows);
}

/**
 * La copie audio gardée par l'app : seulement si le chemin est dans le dossier des envois. Tout autre chemin (fichier
 * d'origine, autre dossier) n'est jamais à elle : on ne le compte pas et on ne l'efface pas.
 * @returns {string|null}
 */
function appCopyOf(stored, uploadsDir = UPLOADS_DIR) {
    if (!stored) return null;
    const resolved = path.resolve(stored);
    return resolved.startsWith(path.resolve(uploadsDir) + path.sep) ? resolved : null;
}

/** Taille en octets de la copie audio gardée par l'app (0 si absente ou hors du dossier des envois). */
function copySize(stored, uploadsDir = UPLOADS_DIR) {
    const copy = appCopyOf(stored, uploadsDir);
    if (!copy) return 0;
    try { return fs.statSync(copy).size; } catch (_) { return 0; }
}

module.exports = { resolveUploadPath, withResolvedPath, appCopyOf, copySize, UPLOADS_DIR };
