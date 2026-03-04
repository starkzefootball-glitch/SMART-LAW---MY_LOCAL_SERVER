// server.js

const express = require('express');
const bodyParser = require('body-parser');
const multer = require('multer');
const bcrypt = require('bcrypt');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = 3000;
const VAULT_DIR = path.join(__dirname, 'user_vaults');

// --- Configuration ---
const saltRounds = 10;

// Ensure the main storage directory exists
if (!fs.existsSync(VAULT_DIR)) {
    fs.mkdirSync(VAULT_DIR);
}

// Global data store (mimics a simple database)
const pinStore = {}; // { 'mobileNumber': 'hashedPin' }

// Multer storage configuration
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        // The userMobileNumber is expected in the request body from the Flutter app.
        // FIX: Ensure req.body.userMobileNumber is correctly sent by the client.
        const mobileNumber = req.body.userMobileNumber || req.params.userMobileNumber; // Use body for upload, params for download (though download is separate route)
        if (!mobileNumber) {
            return cb(new Error('User mobile number is required in the request body.'), null);
        }
        const userDir = path.join(VAULT_DIR, mobileNumber);
        
        if (!fs.existsSync(userDir)) {
            fs.mkdirSync(userDir, { recursive: true });
        }
        cb(null, userDir);
    },
    filename: (req, file, cb) => {
        // Use a timestamp to prevent overwriting files with the same name
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        cb(null, uniqueSuffix + '-' + file.originalname);
    }
});

const upload = multer({ storage: storage });

// --- Middleware ---
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

// Middleware for logging requests (FIX: Ensure `req.url` is used, not `req.path` for full URL log)
app.use((req, res, next) => {
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl}`);
    next();
});

// Utility to create a user-specific file path
const getUserVaultPath = (mobileNumber) => path.join(VAULT_DIR, mobileNumber);

// =================================================================
// 1. PIN LOCK LOGIC (Routes are correct)
// =================================================================

// GET /check_pin/:userMobileNumber
app.get('/check_pin/:userMobileNumber', (req, res) => {
    const mobileNumber = req.params.userMobileNumber;
    const pinExists = !!pinStore[mobileNumber];
    console.log(`Checking PIN status for ${mobileNumber}: ${pinExists}`);
    res.status(200).json({ pinExists });
});

// POST /create_pin
app.post('/create_pin', async (req, res) => {
    const { userMobileNumber, pin } = req.body;
// ... (rest of the /create_pin logic is fine)
    if (!userMobileNumber || !pin || pin.length !== 6) {
        return res.status(400).json({ success: false, message: 'Invalid mobile number or 6-digit PIN required.' });
    }

    try {
        const hashedPin = await bcrypt.hash(pin, saltRounds);
        pinStore[userMobileNumber] = hashedPin;
        console.log(`PIN set successfully for ${userMobileNumber}.`);
        res.status(200).json({ success: true, message: 'PIN set successfully.' });
    } catch (error) {
        console.error('Error setting PIN:', error);
        res.status(500).json({ success: false, message: 'Server error while hashing PIN.' });
    }
});

// POST /verify_pin
app.post('/verify_pin', async (req, res) => {
// ... (rest of the /verify_pin logic is fine)
    const { userMobileNumber, pin } = req.body;
    const hashedPin = pinStore[userMobileNumber];

    if (!hashedPin) {
        return res.status(404).json({ success: false, message: 'PIN not set for this user.' });
    }

    try {
        const match = await bcrypt.compare(pin, hashedPin);
        console.log(`PIN verification for ${userMobileNumber}: ${match}`);
        if (match) {
            return res.status(200).json({ success: true, message: 'Access granted.' });
        } else {
            return res.status(200).json({ success: false, message: 'Incorrect PIN.' });
        }
    } catch (error) {
        console.error('Error verifying PIN:', error);
        res.status(500).json({ success: false, message: 'Server error during verification.' });
    }
});

// =================================================================
// 2. DOCUMENT MANAGEMENT LOGIC
// =================================================================

// GET /list_docs/:userMobileNumber (Route is correct)
app.get('/list_docs/:userMobileNumber', (req, res) => {
// ... (Logic is fine)
    const mobileNumber = req.params.userMobileNumber;
    const userDir = getUserVaultPath(mobileNumber);

    if (!fs.existsSync(userDir)) {
        return res.status(200).json({ documents: [] });
    }

    try {
        const files = fs.readdirSync(userDir);
        const documents = files.map(filename => {
            const filePath = path.join(userDir, filename);
            const stats = fs.statSync(filePath);

            // Reconstruct the original filename from the server name
            const originalNameMatch = filename.match(/(\d+-\d+-)(.*)/);
            const originalName = originalNameMatch ? originalNameMatch[2] : filename;

            return {
                name: originalName,
                filenameOnServer: filename,
                uploadedDate: stats.birthtime.toISOString(),
                size: stats.size,
            };
        });

        res.status(200).json({ documents });
    } catch (error) {
        console.error('Error listing documents:', error);
        res.status(500).json({ message: 'Failed to read document directory.' });
    }
});

// POST /upload_doc/:userMobileNumber (FIX: Changed route name and structure to match Flutter's expected structure)
// The multer setup assumes the mobile number is in the body, but the Flutter code uses the URL path.
// To keep the Flutter code consistent with the other routes, we'll use a URL parameter here too.
// NOTE: We rely on the Flutter client to include userMobileNumber in the POST body as well,
// since Multer's `destination` function runs before route parameters are readily accessible.
// For robust API design, use the structure below.
app.post('/upload_doc/:userMobileNumber', upload.single('document'), (req, res) => {
    if (!req.file) {
        return res.status(400).json({ message: 'No file uploaded.' });
    }
    const mobileNumber = req.params.userMobileNumber; // Get mobile number from URL
    
    // Safety check in case the client used a different key
    if (req.body.userMobileNumber && req.body.userMobileNumber !== mobileNumber) {
         console.warn(`Mobile number mismatch: URL(${mobileNumber}) vs Body(${req.body.userMobileNumber})`);
    }
    
    console.log(`File uploaded: ${req.file.originalname} for user ${mobileNumber}. Server filename: ${req.file.filename}`);
    res.status(200).json({ 
        success: true, 
        message: 'Document uploaded successfully.',
        filenameOnServer: req.file.filename,
    });
});


// GET /download_doc/:userMobileNumber/:filenameOnServer (FIX: Changed route name to match Flutter's expected route)
app.get('/download_doc/:userMobileNumber/:filenameOnServer', (req, res) => {
    const { userMobileNumber, filenameOnServer } = req.params;
    // Ensure filename is decoded for special characters (like '+')
    const decodedFilename = decodeURIComponent(filenameOnServer);
    const filePath = path.join(getUserVaultPath(userMobileNumber), decodedFilename);
    
    console.log(`[Download] Looking for file: ${filePath}`);

    // Check if file exists
    if (!fs.existsSync(filePath)) {
        console.error(`[Download Error] File not found at: ${filePath}`);
        return res.status(404).json({ message: 'File not found.' });
    }
    
    // Reconstruct the original filename for the download header
    const originalNameMatch = decodedFilename.match(/(\d+-\d+-)(.*)/);
    const originalName = originalNameMatch ? originalNameMatch[2] : decodedFilename;

    console.log(`Serving file: ${decodedFilename}. Original name: ${originalName}`);
    
    // Serve the file
    res.setHeader('Content-Disposition', `attachment; filename="${originalName}"`);
    res.sendFile(filePath);
});


// --- Server Start ---
app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n\n✅ Server is running on http://0.0.0.0:${PORT}`);
    console.log('Ensure your Flutter app uses http://YOUR_LOCAL_IP:3000');
    console.log('Vault storage location:', VAULT_DIR);
});