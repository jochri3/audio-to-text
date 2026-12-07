const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolveUploadPath, withResolvedPath } = require('../../src/utils/filePaths');

describe('copie audio retrouvée après déplacement du projet', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uploads-'));
    const here = path.join(dir, 'abc.m4a');
    fs.writeFileSync(here, 'x');
    afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

    test('chemin qui existe : inchangé', () => expect(resolveUploadPath(here, dir)).toBe(here));
    test('ancien emplacement : retrouvé dans le dossier actuel par son nom', () => {
        expect(resolveUploadPath('/ancien/projet/src/public/uploads/abc.m4a', dir)).toBe(here);
    });
    test('introuvable partout : le chemin enregistré est rendu tel quel', () => {
        expect(resolveUploadPath('/ancien/projet/zzz.m4a', dir)).toBe('/ancien/projet/zzz.m4a');
        expect(resolveUploadPath(null, dir)).toBeNull();
    });
    test('lignes de la base', () => {
        expect(withResolvedPath({ id: 1, file_path: '/ancien/abc.m4a' }, dir).file_path).toBe(here);
        expect(withResolvedPath([{ id: 1, file_path: '/x/abc.m4a' }, { id: 2 }], dir)).toEqual([{ id: 1, file_path: here }, { id: 2 }]);
        expect(withResolvedPath(undefined, dir)).toBeUndefined();
    });
});

describe('copie gardée par l’app : seulement dans le dossier des envois', () => {
    const { appCopyOf, copySize } = require('../../src/utils/filePaths');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uploads-'));
    const inside = path.join(dir, 'x.m4a');
    fs.writeFileSync(inside, Buffer.alloc(2048));
    afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

    test('dans le dossier : reconnue, taille lue', () => {
        expect(appCopyOf(inside, dir)).toBe(inside);
        expect(copySize(inside, dir)).toBe(2048);
    });
    test('ailleurs, voisin au nom proche ou « ../ » : jamais à l’app', () => {
        expect(appCopyOf('/Users/moi/Musique/x.m4a', dir)).toBeNull();
        expect(appCopyOf(dir + '-bis/x.m4a', dir)).toBeNull();
        expect(appCopyOf(path.join(dir, '..', 'x.m4a'), dir)).toBeNull();
        expect(appCopyOf(dir, dir)).toBeNull();
        expect(copySize('/Users/moi/Musique/x.m4a', dir)).toBe(0);
        expect(copySize(null, dir)).toBe(0);
        expect(copySize(path.join(dir, 'absent.m4a'), dir)).toBe(0);
    });
});
