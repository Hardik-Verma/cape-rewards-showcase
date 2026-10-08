require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const apiRoutes = require('./routes/api');
const bot = require('./bot/client');

const app = express();
const PORT = process.env.PORT || 3000;

// Enable CORS for all routes (Allows InfinityFree to talk to Render)
app.use(cors());
// Raised limits: admin image uploads send base64 (~33% larger than the file),
// which blows past express's 100kb default and fails with 413.
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ limit: '10mb', extended: true }));

// Redirect www -> apex (e.g. www.capeverse.net -> capeverse.net), preserving path
app.use((req, res, next) => {
    const host = (req.headers.host || '').split(':')[0];
    if (/^www\./i.test(host)) {
        const apex = host.replace(/^www\./i, '');
        return res.redirect(301, 'https://' + apex + req.originalUrl);
    }
    next();
});

// Basic security headers on every response
app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'SAMEORIGIN');
    res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
});

// Dynamically inject GOOGLE_CLIENT_ID into auth pages for instant loading
const fs = require('fs');
app.get(['/login.html', '/register.html'], (req, res, next) => {
    try {
        let html = fs.readFileSync(path.join(__dirname, 'public', req.path), 'utf8');
        const injection = `<script>window.GOOGLE_CLIENT_ID = "${process.env.GOOGLE_CLIENT_ID || ''}";</script>`;
        html = html.replace('<head>', '<head>' + injection);
        res.send(html);
    } catch (e) {
        next();
    }
});

app.use(express.static(path.join(__dirname, 'public')));

app.use('/api', apiRoutes);

// Catch-all 404 handler
app.use((req, res) => {
    res.status(404).sendFile(path.join(__dirname, 'public', '404.html'));
});

app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
});
