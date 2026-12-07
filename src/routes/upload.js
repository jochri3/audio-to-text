const express = require('express');
const multer = require('multer');
const { decodeUploadName } = require('../utils/filenames');
const path = require('path');
const fs = require('fs-extra');
const { v4: uuidv4 } = require('uuid');
const database = require('../models/database');

const router = express.Router();

// Configure multer for file uploads
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        const uploadDir = path.join(__dirname, '../public/uploads');
        fs.ensureDirSync(uploadDir);
        cb(null, uploadDir);
    },
    filename: (req, file, cb) => {
        const uniqueId = uuidv4();
        const ext = path.extname(file.originalname);
        const filename = `${uniqueId}${ext}`;
        cb(null, filename);
    }
});

const fileFilter = (req, file, cb) => {
    // Accept common audio formats
    const allowedMimes = [
        'audio/mpeg',
        'audio/mp3', 
        'audio/wav',
        'audio/wave',
        'audio/x-wav',
        'audio/aac',
        'audio/mp4',
        'audio/m4a',
        'audio/x-m4a',
        'audio/flac',
        'audio/ogg',
        'audio/opus',
        'audio/webm',
        'video/mp4',
        'video/webm',
        'video/quicktime',
        'video/x-msvideo'
    ];

    // .mp4a = AAC audio in an MP4 container, like .m4a. macOS gives it no MIME type, so only the extension can admit it.
    const allowedExts = ['.mp3', '.wav', '.m4a', '.mp4a', '.aac', '.flac', '.ogg', '.opus', '.webm', '.mp4', '.mov', '.avi'];
    const ext = path.extname(file.originalname).toLowerCase();

    if (allowedMimes.includes(file.mimetype) || allowedExts.includes(ext)) {
        cb(null, true);
    } else {
        cb(new Error(`Unsupported file format. Supported formats: ${allowedExts.join(', ')}`), false);
    }
};

const upload = multer({
    storage,
    fileFilter,
    limits: {
        // Large recordings/videos are expected (the audio track is extracted before transcription). MAX_UPLOAD_MB to change.
        fileSize: parseInt(process.env.MAX_UPLOAD_MB || '5120', 10) * 1024 * 1024
    }
});

// Upload endpoint
router.post('/', upload.single('audioFile'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ 
                success: false, 
                error: 'No file uploaded' 
            });
        }

        const fileInfo = {
            filename: req.file.filename,
            // multer hands the name latin1-decoded: "Réunion" from macOS became "Reì union" (see utils/filenames)
            original_filename: decodeUploadName(req.file.originalname),
            file_path: req.file.path,
            file_size: req.file.size,
            duration: null // Will be calculated during transcription
        };

        // Save to database
        const result = await database.insertTranscription(fileInfo);

        res.json({
            success: true,
            transcription: {
                id: result.id,
                ...fileInfo,
                status: 'uploaded'
            }
        });

        // Queue the transcription (FIFO, limited concurrency — see transcriptionService.enqueue)
        setImmediate(() => {
            // Engine chosen for THIS upload in the page (free local unless the person picked OpenAI for the batch)
            const engine = req.body && req.body.engine === 'api' ? 'api' : 'local';
            require('../services/transcriptionService').processTranscription(result.id, { engine });
        });

    } catch (error) {
        console.error('Upload error:', error);
        
        // Clean up file if it was uploaded
        if (req.file && req.file.path) {
            try {
                await fs.unlink(req.file.path);
            } catch (unlinkError) {
                console.error('Error cleaning up file:', unlinkError);
            }
        }

        res.status(500).json({
            success: false,
            error: error.message || 'Upload failed'
        });
    }
});

// Get upload status
router.get('/status/:id', async (req, res) => {
    try {
        const transcription = await database.getTranscriptionById(req.params.id);
        
        if (!transcription) {
            return res.status(404).json({
                success: false,
                error: 'Transcription not found'
            });
        }

        res.json({
            success: true,
            transcription
        });
    } catch (error) {
        console.error('Status check error:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to check status'
        });
    }
});

module.exports = router;
module.exports.fileFilter = fileFilter; // exposed for tests