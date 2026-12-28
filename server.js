/**
 * Локальный сервер: раздача сайта и сохранение новостей в data/news.json.
 * Запуск: npm start
 * Пароль админки: ADMIN_PASSWORD в .env или окружении (не хранить в клиентском JS).
 */
var path = require('path');
var fs = require('fs');
var crypto = require('crypto');
var express = require('express');
var sharp = require('sharp');
var Rating = require('./lib/rating');
var DartsBase = require('./lib/dartsbase');
var RatingScales = require('./js/rating-scales');

function loadEnvFile() {
  var envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  fs.readFileSync(envPath, 'utf8').split(/\r?\n/).forEach(function (line) {
    var s = line.trim();
    if (!s || s.charAt(0) === '#') return;
    var i = s.indexOf('=');
    if (i < 1) return;
    var key = s.slice(0, i).trim();
    var val = s.slice(i + 1).trim();
    if ((val.charAt(0) === '"' && val.charAt(val.length - 1) === '"') ||
        (val.charAt(0) === "'" && val.charAt(val.length - 1) === "'")) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  });
}

loadEnvFile();

var app = express();
var PORT = process.env.PORT || 3000;
var ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
var ADMIN_TOKEN_TTL_MS = parseInt(process.env.ADMIN_TOKEN_TTL_MS || String(12 * 60 * 60 * 1000), 10);
var ADMIN_CORS_ORIGIN = (process.env.ADMIN_CORS_ORIGIN || '').trim();
var NEWS_FILE = path.join(__dirname, 'data', 'news.json');
var COMPETITIONS_FILE = path.join(__dirname, 'data', 'competitions.json');
var DOCUMENTS_FILE = path.join(__dirname, 'data', 'documents.json');
var FRIENDS_FILE = path.join(__dirname, 'data', 'friends.json');
var PHOTOS_FILE = path.join(__dirname, 'data', 'photos.json');
var PEOPLE_FILE = path.join(__dirname, 'data', 'people.json');
var ATHLETES_FILE = path.join(__dirname, 'data', 'athletes.json');
var UPLOADS_PHOTOS_BASE = path.join(__dirname, 'images', 'uploads', 'photos');
var UPLOADS_NEWS_BASE = path.join(__dirname, 'images', 'uploads', 'news');
var UPLOADS_COMPETITIONS_BASE = path.join(__dirname, 'images', 'uploads', 'competitions');
var UPLOADS_FRIENDS_BASE = path.join(__dirname, 'images', 'uploads', 'friends');
var UPLOADS_ATHLETES_BASE = path.join(__dirname, 'images', 'uploads', 'athletes');
var UPLOADS_DOCUMENTS_BASE = path.join(__dirname, 'images', 'uploads', 'documents');
var DOCUMENTS_URL_PREFIX = 'images/uploads/documents/';

/** token -> { expiresAt } */
var adminSessions = Object.create(null);
/** ip -> { count, resetAt } */
var loginAttempts = Object.create(null);
var LOGIN_MAX_ATTEMPTS = 5;
var LOGIN_WINDOW_MS = 15 * 60 * 1000;

if (!ADMIN_PASSWORD) {
  ADMIN_PASSWORD = crypto.randomBytes(18).toString('base64url');
  console.warn('WARNING: ADMIN_PASSWORD не задан. Сгенерирован временный пароль (только для этой сессии процесса):');
  console.warn('  ADMIN_PASSWORD=' + ADMIN_PASSWORD);
  console.warn('Задайте постоянный пароль в файле .env или переменной окружения.');
}

function safeEqualString(a, b) {
  var bufA = Buffer.from(String(a), 'utf8');
  var bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function createAdminToken() {
  var token = crypto.randomBytes(32).toString('hex');
  adminSessions[token] = { expiresAt: Date.now() + ADMIN_TOKEN_TTL_MS };
  return token;
}

function revokeAdminToken(token) {
  if (token && adminSessions[token]) delete adminSessions[token];
}

function isValidAdminToken(token) {
  if (!token || typeof token !== 'string') return false;
  var session = adminSessions[token];
  if (!session) return false;
  if (Date.now() > session.expiresAt) {
    delete adminSessions[token];
    return false;
  }
  return true;
}

function getBearerToken(req) {
  var h = req.headers.authorization || req.headers.Authorization || '';
  if (typeof h === 'string' && h.indexOf('Bearer ') === 0) {
    return h.slice(7).trim();
  }
  var alt = req.headers['x-admin-token'];
  return alt && typeof alt === 'string' ? alt.trim() : '';
}

function clientIp(req) {
  var xf = req.headers['x-forwarded-for'];
  if (xf && typeof xf === 'string') return xf.split(',')[0].trim();
  return req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : 'unknown';
}

function checkLoginRateLimit(ip) {
  var now = Date.now();
  var entry = loginAttempts[ip];
  if (!entry || now > entry.resetAt) {
    loginAttempts[ip] = { count: 0, resetAt: now + LOGIN_WINDOW_MS };
    entry = loginAttempts[ip];
  }
  if (entry.count >= LOGIN_MAX_ATTEMPTS) {
    return { ok: false, retryAfterMs: Math.max(0, entry.resetAt - now) };
  }
  return { ok: true, entry: entry };
}

function requireAuth(req, res, next) {
  var token = getBearerToken(req);
  if (!isValidAdminToken(token)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}

var DOCUMENT_MIME_EXT = {
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'text/plain': 'txt'
};

function extFromDocumentMime(mime) {
  if (!mime) return 'bin';
  var base = String(mime).split(';')[0].trim().toLowerCase();
  if (DOCUMENT_MIME_EXT[base]) return DOCUMENT_MIME_EXT[base];
  if (base.indexOf('pdf') !== -1) return 'pdf';
  return 'bin';
}

function extFromFilename(name) {
  if (!name || typeof name !== 'string') return '';
  var i = name.lastIndexOf('.');
  if (i < 0) return '';
  return name.slice(i + 1).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
}

function sanitizeDocumentBasename(name) {
  var cleaned = String(name || 'document').replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_+/g, '_').slice(0, 60);
  return cleaned || 'document';
}

/** Если url — data:…;base64, сохраняет файл и возвращает item с файловым url. */
function migrateDocumentItem(item, suffix) {
  var dataUrl = item && item.url;
  if (!dataUrl || typeof dataUrl !== 'string' || dataUrl.indexOf('data:') !== 0) {
    return item;
  }
  var m = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!m) return item;
  var ext = extFromDocumentMime(m[1]) || 'bin';
  if (!fs.existsSync(UPLOADS_DOCUMENTS_BASE)) fs.mkdirSync(UPLOADS_DOCUMENTS_BASE, { recursive: true });
  var basename = 'doc-' + Date.now() + '-' + (suffix != null ? suffix + '-' : '') + Math.random().toString(36).slice(2, 10) + '.' + ext;
  var filePath = path.join(UPLOADS_DOCUMENTS_BASE, basename);
  try {
    fs.writeFileSync(filePath, Buffer.from(m[2], 'base64'));
  } catch (e) {
    console.error('Ошибка записи документа:', e.message);
    return item;
  }
  var out = {};
  for (var k in item) if (Object.prototype.hasOwnProperty.call(item, k)) out[k] = item[k];
  out.url = DOCUMENTS_URL_PREFIX + basename;
  if (!out.meta) out.meta = ext.toUpperCase();
  return out;
}

function slugFromCompetition(name) {
  if (!name || typeof name !== 'string') return 'raznoe';
  var s = name.trim().toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-zа-яё0-9\-]/gi, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || 'raznoe';
  return s.slice(0, 80);
}

/** Если в item есть imageDataUrl (base64), сохраняет картинку в папку и возвращает item с imageUrl, без imageDataUrl. suffix — для уникальности при массовой миграции */
function migrateItemImage(item, baseDir, urlPrefix, suffix) {
  var dataUrl = item && item.imageDataUrl;
  if (!dataUrl || typeof dataUrl !== 'string' || dataUrl.indexOf('data:image/') !== 0) {
    return item;
  }
  var m = dataUrl.match(/^data:image\/(\w+);base64,(.+)$/);
  if (!m) return item;
  var ext = (m[1].toLowerCase() === 'jpeg' || m[1].toLowerCase() === 'jpg') ? 'jpg' : (m[1].toLowerCase() === 'png' ? 'png' : 'jpg');
  if (!fs.existsSync(baseDir)) fs.mkdirSync(baseDir, { recursive: true });
  var basename = 'img-' + Date.now() + '-' + (suffix != null ? suffix + '-' : '') + Math.random().toString(36).slice(2, 10) + '.' + ext;
  var filePath = path.join(baseDir, basename);
  try {
    fs.writeFileSync(filePath, Buffer.from(m[2], 'base64'));
  } catch (e) {
    console.error('Ошибка записи изображения:', e.message);
    return item;
  }
  var out = {};
  for (var k in item) if (item.hasOwnProperty(k) && k !== 'imageDataUrl') out[k] = item[k];
  out.imageUrl = urlPrefix + basename;
  return out;
}

// Лимит 50mb — документы с base64 (загруженные файлы) могут быть большими
app.use(express.json({ limit: '50mb' }));

// CORS: по умолчанию только same-origin; при необходимости ADMIN_CORS_ORIGIN=https://example.com
app.use('/api', function (req, res, next) {
  var origin = req.headers.origin;
  if (ADMIN_CORS_ORIGIN && origin === ADMIN_CORS_ORIGIN) {
    res.setHeader('Access-Control-Allow-Origin', ADMIN_CORS_ORIGIN);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
  } else if (!origin) {
    // same-origin / curl — без CORS-заголовков
  } else if (origin === 'http://localhost:' + PORT || origin === 'http://127.0.0.1:' + PORT) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Admin-Token');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

/** Авторизация админки */
app.post('/api/login', function (req, res) {
  var ip = clientIp(req);
  var limit = checkLoginRateLimit(ip);
  if (!limit.ok) {
    res.setHeader('Retry-After', String(Math.ceil(limit.retryAfterMs / 1000)));
    return res.status(429).json({ error: 'Too many login attempts. Try again later.' });
  }
  var password = req.body && req.body.password != null ? String(req.body.password) : '';
  if (!safeEqualString(password, ADMIN_PASSWORD)) {
    limit.entry.count += 1;
    return res.status(401).json({ error: 'Invalid password' });
  }
  delete loginAttempts[ip];
  var token = createAdminToken();
  res.json({
    ok: true,
    token: token,
    expiresInMs: ADMIN_TOKEN_TTL_MS
  });
});

app.post('/api/logout', requireAuth, function (req, res) {
  revokeAdminToken(getBearerToken(req));
  res.json({ ok: true });
});

app.get('/api/auth/check', function (req, res) {
  var token = getBearerToken(req);
  if (!isValidAdminToken(token)) {
    return res.status(401).json({ ok: false });
  }
  res.json({ ok: true });
});

/** API — до раздачи статики */
app.get('/api/news', function (req, res) {
  try {
    var data = [];
    if (fs.existsSync(NEWS_FILE)) {
      var raw = fs.readFileSync(NEWS_FILE, 'utf8');
      var parsed = JSON.parse(raw);
      data = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.news) ? parsed.news : []);
    }
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json(data);
  } catch (e) {
    res.json([]);
  }
});

app.post('/api/save-news', requireAuth, function (req, res) {
  var raw = Array.isArray(req.body) ? req.body : [];
  try {
    var data = raw.map(function (item, idx) {
      var migrated = migrateItemImage(item, UPLOADS_NEWS_BASE, 'images/uploads/news/', idx);
      return { id: migrated.id, title: migrated.title, text: migrated.text, date: migrated.date, imageUrl: migrated.imageUrl || undefined };
    });
    var dir = path.dirname(NEWS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(NEWS_FILE, JSON.stringify(data, null, 2), 'utf8');
    console.log('Записано новостей:', data.length);
    res.json({ ok: true });
  } catch (e) {
    console.error('Ошибка записи news.json:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/competitions', function (req, res) {
  try {
    var data = [];
    if (fs.existsSync(COMPETITIONS_FILE)) {
      var raw = fs.readFileSync(COMPETITIONS_FILE, 'utf8');
      var parsed = JSON.parse(raw);
      data = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.competitions) ? parsed.competitions : []);
    }
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json(data);
  } catch (e) {
    res.json([]);
  }
});

app.post('/api/save-competitions', requireAuth, function (req, res) {
  var raw = Array.isArray(req.body) ? req.body : [];
  try {
    var data = raw.map(function (item, idx) {
      var migrated = migrateItemImage(item, UPLOADS_COMPETITIONS_BASE, 'images/uploads/competitions/', idx);
      return { id: migrated.id, title: migrated.title, text: migrated.text, date: migrated.date, status: migrated.status, imageUrl: migrated.imageUrl || undefined };
    });
    var dir = path.dirname(COMPETITIONS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(COMPETITIONS_FILE, JSON.stringify(data, null, 2), 'utf8');
    console.log('Записано соревнований:', data.length);
    res.json({ ok: true });
  } catch (e) {
    console.error('Ошибка записи competitions.json:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/documents', function (req, res) {
  try {
    var data = [];
    if (fs.existsSync(DOCUMENTS_FILE)) {
      var raw = fs.readFileSync(DOCUMENTS_FILE, 'utf8');
      var parsed = JSON.parse(raw);
      data = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.documents) ? parsed.documents : []);
    }
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json(data);
  } catch (e) {
    res.json([]);
  }
});

app.post('/api/save-documents', requireAuth, function (req, res) {
  if (req.body === undefined || req.body === null) {
    return res.status(413).json({ error: 'Payload too large or invalid JSON' });
  }
  if (!Array.isArray(req.body)) {
    return res.status(400).json({ error: 'Body must be a JSON array' });
  }
  try {
    var data = req.body.map(function (item, idx) {
      var migrated = migrateDocumentItem(item, idx);
      return {
        id: migrated.id,
        title: migrated.title,
        url: migrated.url,
        meta: migrated.meta || undefined
      };
    });
    var dir = path.dirname(DOCUMENTS_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(DOCUMENTS_FILE, JSON.stringify(data, null, 2), 'utf8');
    console.log('Записано документов:', data.length);
    res.json({ ok: true });
  } catch (e) {
    console.error('Ошибка записи documents.json:', e.message);
    res.status(500).json({ error: e.message });
  }
});

/** Загрузка документа (PDF/DOC/DOCX). Тело: { fileBase64, filename }. Ответ: { url, meta } */
app.post('/api/upload-document', requireAuth, function (req, res) {
  if (req.body == null) return res.status(413).json({ error: 'Payload too large or invalid JSON' });
  var fileBase64 = req.body.fileBase64;
  var filename = req.body.filename || 'document';
  if (!fileBase64 || typeof fileBase64 !== 'string') {
    return res.status(400).json({ error: 'fileBase64 required' });
  }
  var m = fileBase64.match(/^data:([^;]+);base64,(.+)$/);
  if (!m) return res.status(400).json({ error: 'Invalid base64 file' });
  var ext = extFromFilename(filename) || extFromDocumentMime(m[1]) || 'bin';
  if (['pdf', 'doc', 'docx', 'xls', 'xlsx', 'txt'].indexOf(ext) === -1) {
    return res.status(400).json({ error: 'Unsupported file type' });
  }
  if (!fs.existsSync(UPLOADS_DOCUMENTS_BASE)) fs.mkdirSync(UPLOADS_DOCUMENTS_BASE, { recursive: true });
  var safeName = sanitizeDocumentBasename(path.basename(filename, path.extname(filename)));
  var basename = 'doc-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10) + '-' + safeName + '.' + ext;
  var filePath = path.join(UPLOADS_DOCUMENTS_BASE, basename);
  try {
    fs.writeFileSync(filePath, Buffer.from(m[2], 'base64'));
  } catch (e) {
    console.error('Ошибка записи документа:', e.message);
    return res.status(500).json({ error: e.message });
  }
  res.json({ url: DOCUMENTS_URL_PREFIX + basename, meta: ext.toUpperCase() });
});

app.get('/api/friends', function (req, res) {
  try {
    var data = [];
    if (fs.existsSync(FRIENDS_FILE)) {
      var raw = fs.readFileSync(FRIENDS_FILE, 'utf8');
      var parsed = JSON.parse(raw);
      data = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.friends) ? parsed.friends : []);
    }
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json(data);
  } catch (e) {
    res.json([]);
  }
});

app.post('/api/save-friends', requireAuth, function (req, res) {
  if (req.body === undefined || req.body === null) {
    return res.status(413).json({ error: 'Payload too large or invalid JSON' });
  }
  if (!Array.isArray(req.body)) {
    return res.status(400).json({ error: 'Body must be a JSON array' });
  }
  var data = req.body;
  try {
    var dir = path.dirname(FRIENDS_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(FRIENDS_FILE, JSON.stringify(data, null, 2), 'utf8');
    console.log('Записано друзей:', data.length);
    res.json({ ok: true });
  } catch (e) {
    console.error('Ошибка записи friends.json:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/photos', function (req, res) {
  try {
    var data = [];
    if (fs.existsSync(PHOTOS_FILE)) {
      var raw = fs.readFileSync(PHOTOS_FILE, 'utf8');
      var parsed = JSON.parse(raw);
      data = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.photos) ? parsed.photos : []);
    }
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json(data);
  } catch (e) {
    res.json([]);
  }
});

app.post('/api/save-photos', requireAuth, function (req, res) {
  if (req.body === undefined || req.body === null) {
    return res.status(413).json({ error: 'Payload too large or invalid JSON' });
  }
  if (!Array.isArray(req.body)) {
    return res.status(400).json({ error: 'Body must be a JSON array' });
  }
  var data = req.body;
  try {
    var dir = path.dirname(PHOTOS_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(PHOTOS_FILE, JSON.stringify(data, null, 2), 'utf8');
    console.log('Записано фотографий:', data.length);
    res.json({ ok: true });
  } catch (e) {
    console.error('Ошибка записи photos.json:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/upload-photo', requireAuth, function (req, res) {
  if (req.body === undefined || req.body === null) {
    return res.status(413).json({ error: 'Payload too large or invalid JSON' });
  }
  var competition = (req.body.competition || '').trim() || 'Разное';
  var caption = (req.body.caption || '').trim() || '';
  var imageBase64 = req.body.imageBase64;
  var filename = (req.body.filename || 'image').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 60);
  if (!imageBase64 || typeof imageBase64 !== 'string') {
    return res.status(400).json({ error: 'imageBase64 required' });
  }
  var m = imageBase64.match(/^data:image\/(\w+);base64,(.+)$/);
  if (!m) {
    return res.status(400).json({ error: 'Invalid base64 image' });
  }
  var ext = m[1].toLowerCase() === 'jpeg' || m[1].toLowerCase() === 'jpg' ? 'jpg' : (m[1].toLowerCase() === 'png' ? 'png' : 'jpg');
  var slug = slugFromCompetition(competition);
  var photoDir = path.join(UPLOADS_PHOTOS_BASE, slug);
  if (!fs.existsSync(photoDir)) {
    fs.mkdirSync(photoDir, { recursive: true });
  }
  var id = Date.now() + '-' + Math.random().toString(36).slice(2, 10);
  var basename = id + '.' + ext;
  var filePath = path.join(photoDir, basename);
  var buffer = Buffer.from(m[2], 'base64');
  try {
    fs.writeFileSync(filePath, buffer);
  } catch (e) {
    console.error('Ошибка записи фото:', e.message);
    return res.status(500).json({ error: e.message });
  }
  var url = '/images/uploads/photos/' + slug + '/' + basename;
  var thumbBasename = id + '-thumb.jpg';
  var thumbPath = path.join(photoDir, thumbBasename);
  var thumbUrl = '/images/uploads/photos/' + slug + '/' + thumbBasename;
  sharp(filePath)
    .resize(400, null, { withoutEnlargement: true })
    .jpeg({ quality: 82 })
    .toFile(thumbPath)
    .then(function () {
      res.json({ url: url, thumbUrl: thumbUrl });
    })
    .catch(function (err) {
      console.warn('Превью не создано:', err.message);
      res.json({ url: url });
    });
});

/** Загрузка изображений для новостей и соревнований. Тело: { imageBase64, type: "news"|"competition" }. Ответ: { url } */
app.post('/api/upload-image', requireAuth, function (req, res) {
  if (req.body == null) return res.status(413).json({ error: 'Payload too large or invalid JSON' });
  var imageBase64 = req.body.imageBase64;
  var type = (req.body.type || '').toLowerCase();
  if (type !== 'news' && type !== 'competition' && type !== 'friend' && type !== 'athlete') return res.status(400).json({ error: 'type must be "news", "competition", "friend" or "athlete"' });
  if (!imageBase64 || typeof imageBase64 !== 'string') return res.status(400).json({ error: 'imageBase64 required' });
  var m = imageBase64.match(/^data:image\/(\w+);base64,(.+)$/);
  if (!m) return res.status(400).json({ error: 'Invalid base64 image' });
  var ext = (m[1].toLowerCase() === 'jpeg' || m[1].toLowerCase() === 'jpg') ? 'jpg' : (m[1].toLowerCase() === 'png' ? 'png' : 'jpg');
  var baseDir = type === 'news' ? UPLOADS_NEWS_BASE : (type === 'competition' ? UPLOADS_COMPETITIONS_BASE : (type === 'athlete' ? UPLOADS_ATHLETES_BASE : UPLOADS_FRIENDS_BASE));
  if (!fs.existsSync(baseDir)) fs.mkdirSync(baseDir, { recursive: true });
  var basename = 'img-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10) + '.' + ext;
  var filePath = path.join(baseDir, basename);
  try {
    fs.writeFileSync(filePath, Buffer.from(m[2], 'base64'));
  } catch (e) {
    console.error('Ошибка записи изображения:', e.message);
    return res.status(500).json({ error: e.message });
  }
  var urlPrefix = type === 'news' ? 'images/uploads/news/' : (type === 'competition' ? 'images/uploads/competitions/' : (type === 'athlete' ? 'images/uploads/athletes/' : 'images/uploads/friends/'));
  res.json({ url: urlPrefix + basename });
});

/** Одноразовая миграция: вынести imageDataUrl из news.json и competitions.json в файлы, перезаписать JSON без base64. Вызовите: POST /api/migrate-images */
app.post('/api/migrate-images', requireAuth, function (req, res) {
  var result = { news: 0, competitions: 0 };
  try {
    if (fs.existsSync(NEWS_FILE)) {
      var raw = fs.readFileSync(NEWS_FILE, 'utf8');
      var parsed = JSON.parse(raw);
      var newsData = Array.isArray(parsed) ? parsed : (parsed && parsed.news) ? parsed.news : [];
      var migratedNews = newsData.map(function (item, idx) {
        var m = migrateItemImage(item, UPLOADS_NEWS_BASE, 'images/uploads/news/', idx);
        return { id: m.id, title: m.title, text: m.text, date: m.date, imageUrl: m.imageUrl || undefined };
      });
      fs.writeFileSync(NEWS_FILE, JSON.stringify(migratedNews, null, 2), 'utf8');
      result.news = migratedNews.length;
      console.log('Миграция новостей: записей', result.news);
    }
    if (fs.existsSync(COMPETITIONS_FILE)) {
      var raw2 = fs.readFileSync(COMPETITIONS_FILE, 'utf8');
      var parsed2 = JSON.parse(raw2);
      var compData = Array.isArray(parsed2) ? parsed2 : (parsed2 && parsed2.competitions) ? parsed2.competitions : [];
      var migratedComp = compData.map(function (item, idx) {
        var m = migrateItemImage(item, UPLOADS_COMPETITIONS_BASE, 'images/uploads/competitions/', idx);
        return { id: m.id, title: m.title, text: m.text, date: m.date, status: m.status, imageUrl: m.imageUrl || undefined };
      });
      fs.writeFileSync(COMPETITIONS_FILE, JSON.stringify(migratedComp, null, 2), 'utf8');
      result.competitions = migratedComp.length;
      console.log('Миграция соревнований: записей', result.competitions);
    }
    res.json({ ok: true, news: result.news, competitions: result.competitions });
  } catch (e) {
    console.error('Ошибка миграции:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/athletes', function (req, res) {
  try {
    var data = [];
    if (fs.existsSync(ATHLETES_FILE)) {
      var raw = fs.readFileSync(ATHLETES_FILE, 'utf8');
      var parsed = JSON.parse(raw);
      data = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.athletes) ? parsed.athletes : []);
    }
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json(data);
  } catch (e) {
    res.json([]);
  }
});

app.post('/api/save-athletes', requireAuth, function (req, res) {
  if (req.body === undefined || req.body === null) {
    return res.status(413).json({ error: 'Payload too large or invalid JSON' });
  }
  if (!Array.isArray(req.body)) {
    return res.status(400).json({ error: 'Body must be a JSON array' });
  }
  var data = req.body.map(function (item) {
    return {
      id: item && item.id,
      name: item && item.name ? String(item.name).trim() : '',
      photoUrl: item && item.photoUrl ? String(item.photoUrl).trim() : '',
      rank: item && item.rank ? String(item.rank).trim() : '',
      experience: item && item.experience ? String(item.experience).trim() : '',
      darts: item && item.darts ? String(item.darts).trim() : ''
    };
  }).filter(function (item) { return item.name; });
  try {
    var dir = path.dirname(ATHLETES_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(ATHLETES_FILE, JSON.stringify(data, null, 2), 'utf8');
    console.log('Записано спортсменов:', data.length);
    res.json({ ok: true });
  } catch (e) {
    console.error('Ошибка записи athletes.json:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/people', function (req, res) {
  try {
    var data = [];
    if (fs.existsSync(PEOPLE_FILE)) {
      var raw = fs.readFileSync(PEOPLE_FILE, 'utf8');
      var parsed = JSON.parse(raw);
      data = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.list) ? parsed.list : []);
    }
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json(data);
  } catch (e) {
    res.json([]);
  }
});

app.post('/api/save-people', requireAuth, function (req, res) {
  if (req.body === undefined || req.body === null) {
    return res.status(413).json({ error: 'Payload too large or invalid JSON' });
  }
  var data = Array.isArray(req.body) ? req.body : (req.body && Array.isArray(req.body.list) ? req.body.list : []);
  try {
    var dir = path.dirname(PEOPLE_FILE);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(PEOPLE_FILE, JSON.stringify(data, null, 2), 'utf8');
    console.log('Записано людей:', data.length);
    res.json({ ok: true });
  } catch (e) {
    console.error('Ошибка записи people.json:', e.message);
    res.status(500).json({ error: e.message });
  }
});

var ratingStore = Rating.createStore(__dirname);

function sendRatingError(res, e) {
  if (!e.status) console.error('Ошибка рейтинга:', e.message);
  res.status(e.status || 500).json({ error: e.status ? e.message : 'Не удалось обработать рейтинг', code: e.code });
}

app.get('/api/rating', function (req, res) {
  try {
    res.setHeader('Cache-Control', 'no-cache');
    res.json(ratingStore.read().categories);
  } catch (e) {
    sendRatingError(res, e);
  }
});

app.get('/api/rating/top', function (req, res) {
  try {
    res.setHeader('Cache-Control', 'no-cache');
    res.json(ratingStore.top(3));
  } catch (e) {
    sendRatingError(res, e);
  }
});

app.post('/api/rating/save', requireAuth, function (req, res) {
  try {
    var body = req.body || {};
    res.json({ ok: true, data: ratingStore.saveTable(body.category, body.data) });
  } catch (e) {
    sendRatingError(res, e);
  }
});

app.post('/api/rating/tournament', requireAuth, function (req, res) {
  try {
    res.json({ ok: true, data: ratingStore.saveTournament(req.body || {}) });
  } catch (e) {
    sendRatingError(res, e);
  }
});

app.post('/api/rating/dartsbase', requireAuth, async function (req, res) {
  var body = req.body || {};
  var cat = RatingScales.getCategory(body.category);
  if (!cat) return res.status(400).json({ error: 'Неизвестный рейтинг' });
  var links = String(body.links || '').split(/[\s,;]+/).filter(Boolean);
  if (!links.length) return res.status(400).json({ error: 'Вставьте ссылку на соревнование в ДартсБазе' });
  var ids = [];
  for (var i = 0; i < links.length; i++) {
    var id = DartsBase.parseTournamentId(links[i]);
    if (!id) return res.status(400).json({ error: 'Нужна ссылка вида https://dartsbase.ru/tournaments/21988' });
    if (ids.indexOf(id) < 0) ids.push(id);
  }
  if (ids.length > 5) return res.status(400).json({ error: 'Можно указать не больше пяти ссылок' });

  var tournaments;
  try {
    tournaments = await Promise.all(ids.map(function (tid) { return DartsBase.loadTournament(tid); }));
  } catch (e) {
    return res.status(502).json({ error: 'Не удалось загрузить турнир из ДартсБазы: ' + e.message });
  }

  try {
    var merged = DartsBase.mergeTournaments(tournaments);
    if (!merged.entries.length) return res.status(422).json({ error: 'В турнире ДартсБазы не найден список участников' });
    var warnings = merged.warnings.slice();
    if (merged.primary.teams !== cat.doubles) {
      warnings.unshift(merged.primary.teams
        ? 'В ДартсБазе это командный турнир, а выбран личный рейтинг.'
        : 'В ДартсБазе это личный турнир, а выбран парный рейтинг.');
    }
    var people = [];
    try {
      var parsed = JSON.parse(fs.readFileSync(PEOPLE_FILE, 'utf8'));
      people = Array.isArray(parsed) ? parsed : (parsed.list || []);
    } catch (e) { /* список людей необязателен */ }
    var state = ratingStore.read();
    var match = Rating.createMatcher(state, cat.id, people);
    var results = [];
    merged.entries.forEach(function (entry) {
      entry.players.forEach(function (p) {
        var m = match(p);
        results.push({
          dbId: p.id,
          dbName: p.name,
          info: [entry.team, p.birthYear, p.city].filter(Boolean).join(', '),
          name: m.name,
          match: m.match,
          place: entry.place || '',
          derived: !!entry.derived
        });
      });
    });

    var unknown = results.filter(function (r) { return r.match === 'unknown'; }).slice(0, 24);
    var queue = unknown.slice();
    var deadline = Date.now() + 10000;
    await Promise.all([0, 1, 2, 3].map(async function () {
      while (queue.length && Date.now() < deadline) {
        var r = queue.shift();
        var full = await DartsBase.loadFullName(r.dbId);
        if (full && Rating.nameKey(full) === Rating.nameKey(r.dbName)) r.name = full;
      }
    }));

    var imported = state.categories[cat.id].tournaments.filter(function (t) {
      return (t.sources || []).some(function (s) { return ids.indexOf(s) >= 0; });
    })[0];
    if (imported) warnings.unshift('Этот турнир уже внесён в рейтинг за ' + imported.date + '.');

    res.json({
      title: merged.primary.title,
      date: merged.primary.date,
      sources: ids,
      warnings: warnings,
      results: results
    });
  } catch (e) {
    sendRatingError(res, e);
  }
});

// Статика: картинки — долгий кэш; HTML — всегда перепроверка; JS/CSS/JSON — короткий кэш
app.use('/images', express.static(path.join(__dirname, 'images'), {
  maxAge: '1y',
  immutable: true,
  setHeaders: function (res) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  }
}));
app.use(express.static(__dirname, {
  etag: true,
  lastModified: true,
  setHeaders: function (res, filePath) {
    if (/\.html?$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'no-cache');
      return;
    }
    if (/\.(js|css)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=300, must-revalidate');
      return;
    }
    if (/\.json$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'public, max-age=60');
    }
  }
}));

app.listen(PORT, function () {
  console.log('Сайт: http://localhost:' + PORT);
  console.log('Новости сохраняются в data/news.json');
  console.log('Админ-API защищён токеном (POST /api/login)');
});
