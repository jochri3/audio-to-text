// Which files the upload accepts. macOS gives .mp4a (and sometimes .m4a) no MIME type: the browser and multer then
// report "" or "application/octet-stream", so the extension must be enough on its own.
jest.mock('../../src/models/database', () => ({}));
const { fileFilter } = require('../../src/routes/upload');

const accepts = file => new Promise(resolve => fileFilter({}, file, (err, ok) => resolve(!err && ok === true)));

describe('upload file filter', () => {
    it('accepts .mp4a even without a MIME type', async () => {
        expect(await accepts({ originalname: 'Enregistrement 1.mp4a', mimetype: 'application/octet-stream' })).toBe(true);
        expect(await accepts({ originalname: 'Réunion.MP4A', mimetype: '' })).toBe(true);
    });

    it('still accepts the formats that worked before', async () => {
        for (const name of ['a.mp3', 'a.wav', 'a.m4a', 'a.aac', 'a.flac', 'a.ogg', 'a.opus', 'a.webm', 'a.mp4', 'a.mov', 'a.avi'])
            expect(await accepts({ originalname: name, mimetype: 'application/octet-stream' })).toBe(true);
        expect(await accepts({ originalname: 'sans-extension', mimetype: 'audio/x-m4a' })).toBe(true);
    });

    it('still refuses what is not audio or video', async () => {
        expect(await accepts({ originalname: 'notes.pdf', mimetype: 'application/pdf' })).toBe(false);
        expect(await accepts({ originalname: 'script.mp4a.exe', mimetype: 'application/octet-stream' })).toBe(false);
    });
});
