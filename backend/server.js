import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';
import mongoose from 'mongoose';
import DashboardSnapshot from './models/DashboardSnapshot.js';
import CalendarEvent from './models/CalendarEvent.js';
import PublicHoliday from './models/PublicHoliday.js';
import NewsSignal from './models/NewsSignal.js';
import OddsSnapshot from './models/OddsSnapshot.js';
import AudienceInterest from './models/AudienceInterest.js';
import ContextSignal from './models/ContextSignal.js';
import User from './models/User.js';
import AuthSession from './models/AuthSession.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const publicRoot = path.join(root, 'public');
let mongoState = 'not_configured';
let retryTimer;
const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.geojson': 'application/geo+json; charset=utf-8',
  '.svg': 'image/svg+xml'
};

const SESSION_COOKIE = 'arenascope_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const HASH_ITERATIONS = 210_000;

function jsonResponse(response, status, payload) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  }).end(JSON.stringify(payload));
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 16_384) throw Object.assign(new Error('Request body is too large'), { statusCode: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { statusCode: 400 });
  }
}

function hashToken(value) {
  return createHash('sha256').update(value).digest('hex');
}

function passwordHash(password, salt) {
  return pbkdf2Sync(password, salt, HASH_ITERATIONS, 32, 'sha256').toString('hex');
}

function verifyPassword(password, salt, expectedHash) {
  const actual = Buffer.from(passwordHash(password, salt), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function parseCookies(header) {
  const cookies = {};
  for (const part of (header || '').split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    cookies[part.slice(0, separator).trim()] = decodeURIComponent(part.slice(separator + 1).trim());
  }
  return cookies;
}

function sessionCookie(token) {
  const secure = process.env.APP_URL?.startsWith('https://') ? '; Secure' : '';
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure}`;
}

function clearSessionCookie() {
  const secure = process.env.APP_URL?.startsWith('https://') ? '; Secure' : '';
  return `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secure}`;
}

async function getAuthenticatedUser(request) {
  const token = parseCookies(request.headers.cookie)[SESSION_COOKIE];
  if (!token) return null;
  const session = await AuthSession.findOne({
    sessionTokenHash: hashToken(token),
    expiresAt: { $gt: new Date() }
  }).lean().maxTimeMS(1_500);
  if (!session) return null;
  return User.findById(session.userId).select({ name: 1, email: 1, verifiedAt: 1 }).lean().maxTimeMS(1_500);
}

function publicUser(user) {
  return user ? { id: String(user._id), name: user.name, email: user.email, verified: Boolean(user.verifiedAt) } : null;
}

const demoSnapshot = {
  updatedAt: new Date().toISOString(),
  metrics: [
    { label: 'Market attention', value: 78.4, change: 12.8, unit: 'index', series: [42, 48, 45, 54, 51, 59, 55, 62, 58, 69, 64, 74, 69, 78, 72, 81, 76, 84, 79, 91, 82, 88, 79, 86] },
    { label: 'News momentum', value: 64.2, change: 8.3, unit: 'index', series: [34, 39, 38, 42, 45, 43, 48, 47, 53, 49, 56, 53, 60, 57, 63, 58, 68, 61, 65, 62, 69, 66, 72, 68] },
    { label: 'Odds volatility', value: 32.8, change: -4.6, unit: 'index', series: [61, 57, 59, 53, 55, 49, 53, 47, 50, 45, 49, 43, 46, 41, 44, 38, 43, 37, 40, 35, 38, 33, 36, 32] },
    { label: 'Live events', value: 24, change: 6, unit: 'events', series: [12, 14, 11, 16, 13, 18, 16, 20, 17, 19, 15, 21, 18, 23, 17, 20, 16, 22, 18, 24, 19, 21, 17, 24] }
  ],
  events: [
    { sport: 'Football', competition: 'UEFA Champions League', event: 'Real Madrid vs. Manchester City', region: 'Europe', time: '20:00', attention: 94, change: '+18.4%', status: 'UPCOMING', flag: '⚽' },
    { sport: 'Basketball', competition: 'NBA · Regular season', event: 'Lakers vs. Warriors', region: 'North America', time: '22:30', attention: 87, change: '+12.1%', status: 'LIVE SOON', flag: '🏀' },
    { sport: 'Tennis', competition: 'ATP · Indian Wells', event: 'Sinner vs. Medvedev', region: 'Global', time: '18:15', attention: 72, change: '+9.6%', status: 'LIVE', flag: '🎾' },
    { sport: 'Football', competition: 'Premier League', event: 'Arsenal vs. Chelsea', region: 'United Kingdom', time: '19:45', attention: 69, change: '+6.8%', status: 'UPCOMING', flag: '⚽' },
    { sport: 'Ice hockey', competition: 'NHL · Regular season', event: 'Rangers vs. Bruins', region: 'North America', time: '23:00', attention: 53, change: '+3.2%', status: 'UPCOMING', flag: '🏒' }
  ],
  regions: [
    { name: 'United Kingdom', code: 'GB', value: 86, change: '+14.2%', status: 'live' },
    { name: 'United States', code: 'US', value: 78, change: '+11.8%', status: 'live' },
    { name: 'Germany', code: 'DE', value: 71, change: '+9.4%', status: 'live' },
    { name: 'Spain', code: 'ES', value: 65, change: '+7.1%', status: 'upcoming' },
    { name: 'Brazil', code: 'BR', value: 58, change: '+4.6%', status: 'upcoming' }
  ],
  sources: [
    { name: 'News coverage', provider: 'GDELT', state: 'Operational', tone: 'good', ago: '2 min ago' },
    { name: 'Audience interest', provider: 'Wikipedia', state: 'Operational', tone: 'good', ago: '18 min ago' },
    { name: 'Event schedule', provider: 'Sports data', state: 'Delayed', tone: 'warn', ago: '42 min ago' },
    { name: 'Odds movement', provider: 'Open odds', state: 'Operational', tone: 'good', ago: '5 min ago' }
  ]
};

async function loadEnvironment() {
  try {
    const contents = await readFile(path.join(root, '.env'), 'utf8');
    for (const line of contents.split(/\r?\n/)) {
      const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!match || Object.hasOwn(process.env, match[1])) continue;
      let value = match[2];
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      } else {
        value = value.replace(/\s+#.*$/, '');
      }
      process.env[match[1]] = value;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error(JSON.stringify({ level: 'error', message: 'Could not load local environment file', error: error.message }));
    }
  }
}

function scheduleMongoRetry() {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    void connectMongo();
  }, 30_000);
  retryTimer.unref();
}

function safeMongoError(error) {
  return String(error.message || error.name || 'MongoDB error')
    .replace(/mongodb(?:\+srv)?:\/\/[^/\s]+@/gi, 'mongodb+srv://[redacted]@');
}

function databaseNameFromUri(uri) {
  try {
    const pathname = new URL(uri).pathname;
    return pathname.length > 1 ? decodeURIComponent(pathname.slice(1)) : 'arenascope';
  } catch {
    return 'arenascope';
  }
}

async function connectMongo() {
  const uri = process.env.MONGODB_URI?.trim();
  if (!uri || /mongodb(?:\+srv)?:\/\/username:password@/i.test(uri)) {
    mongoState = 'not_configured';
    console.log(JSON.stringify({ level: 'info', message: 'MongoDB URI is not configured; using demo snapshot' }));
    return;
  }
  if (mongoState === 'connecting' || mongoState === 'connected') return;

  mongoState = 'connecting';
  const databaseName = databaseNameFromUri(uri);
  try {
    await mongoose.connect(uri, {
      dbName: databaseName,
      serverSelectionTimeoutMS: 7_000,
      connectTimeoutMS: 7_000,
      maxPoolSize: 5
    });
    await DashboardSnapshot.updateOne(
      { key: 'main' },
      { $setOnInsert: { key: 'main', data: demoSnapshot, updatedAt: new Date() } },
      { upsert: true }
    );
    mongoState = 'connected';
    console.log(JSON.stringify({ level: 'info', message: 'MongoDB connected', database: databaseName }));
  } catch (error) {
    mongoState = 'disconnected';
    console.warn(JSON.stringify({ level: 'warn', message: 'MongoDB connection failed; serving demo snapshot', error: safeMongoError(error) }));
    scheduleMongoRetry();
  }
}

mongoose.connection.on('disconnected', () => {
  if (mongoState === 'connected') {
    mongoState = 'disconnected';
    console.warn(JSON.stringify({ level: 'warn', message: 'MongoDB disconnected; serving demo snapshot' }));
    scheduleMongoRetry();
  }
});
mongoose.connection.on('error', (error) => {
  console.warn(JSON.stringify({ level: 'warn', message: 'MongoDB reported a connection error', error: safeMongoError(error) }));
});

async function getSnapshot() {
  if (mongoState !== 'connected') return { ...demoSnapshot, source: 'demo' };
  try {
    const savedSnapshot = await DashboardSnapshot.findOne({ key: 'main' })
      .select({ data: 1, updatedAt: 1, _id: 0 })
      .lean()
      .maxTimeMS(1_500);
    if (savedSnapshot?.data) {
      return { ...savedSnapshot.data, updatedAt: savedSnapshot.updatedAt, source: 'mongodb' };
    }
  } catch (error) {
    console.warn(JSON.stringify({ level: 'warn', message: 'MongoDB snapshot read failed; serving demo snapshot', error: safeMongoError(error) }));
  }
  return { ...demoSnapshot, source: 'demo' };
}

function parseCalendarDate(value, label) {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return { error: `${label} must use YYYY-MM-DD format` };
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    return { error: `${label} is not a valid date` };
  }
  return parsed;
}

function fixtureDurationMs(sport) {
  const normalized = String(sport || '').trim().toLowerCase();
  if (normalized === 'football' || normalized === 'soccer') return 150 * 60_000;
  if (normalized === 'basketball') return 180 * 60_000;
  if (normalized === 'baseball') return 210 * 60_000;
  if (normalized === 'ice hockey' || normalized === 'hockey') return 180 * 60_000;
  if (normalized === 'tennis' || normalized === 'fighting' || normalized === 'mma' || normalized === 'boxing') return 300 * 60_000;
  return 180 * 60_000;
}

function getFixtureStatus(event, now = new Date()) {
  const storedStatus = String(event.status || '').trim().toLowerCase();
  if (storedStatus === 'finished' || storedStatus === 'completed' || storedStatus === 'cancelled') {
    return storedStatus === 'cancelled' ? 'cancelled' : 'finished';
  }
  if (storedStatus === 'ongoing' || storedStatus === 'live') return 'ongoing';

  const start = new Date(event.startAt);
  if (Number.isNaN(start.getTime())) return 'scheduled';
  const nowMs = now.getTime();
  if (nowMs < start.getTime()) return 'scheduled';
  if (nowMs <= start.getTime() + fixtureDurationMs(event.sport)) return 'ongoing';
  return 'finished';
}

async function getCalendarEvents(url, response) {
  const limitValue = url.searchParams.get('limit') || '50';
  const limit = Number(limitValue);
  if (!/^\d+$/.test(limitValue) || limit < 1 || limit > 100) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'limit must be an integer from 1 to 100' }));
    return;
  }

  const country = url.searchParams.get('country')?.trim().toUpperCase();
  if (country && !/^[A-Z]{2,3}$/.test(country)) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'country must be an ISO-2 or ISO-3 code' }));
    return;
  }

  const sport = url.searchParams.get('sport')?.trim();
  if (sport && (sport.length > 40 || /[<>]/.test(sport))) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'sport must be 40 characters or fewer' }));
    return;
  }
  const league = url.searchParams.get('league')?.trim();
  if (league && (league.length > 100 || /[<>]/.test(league))) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'league must be 100 characters or fewer' }));
    return;
  }

  const from = parseCalendarDate(url.searchParams.get('from'), 'from');
  const to = parseCalendarDate(url.searchParams.get('to'), 'to');
  if (from?.error || to?.error) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: from?.error || to?.error }));
    return;
  }

  const startAt = from || new Date(Date.now());
  const endAt = to ? new Date(to.getTime() + 86_400_000) : new Date(startAt.getTime() + 90 * 86_400_000);
  if (startAt >= endAt || endAt.getTime() - startAt.getTime() > 90 * 86_400_000) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'date range must be ordered and no longer than 90 days' }));
    return;
  }

  if (mongoState !== 'connected') {
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ events: [], source: 'unavailable', updatedAt: null }));
    return;
  }

  try {
    const filter = { startAt: { $gte: startAt, $lt: endAt } };
    if (sport) filter.sport = new RegExp(`^${sport.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    if (country) filter.countryCode = country;
    const [storedEvents, latest] = await Promise.all([
      CalendarEvent.find(filter).sort({ startAt: 1 }).limit(limit).lean().maxTimeMS(2_000),
      CalendarEvent.findOne(filter).sort({ fetchedAt: -1 }).select({ fetchedAt: 1, _id: 0 }).lean().maxTimeMS(2_000)
    ]);
    let holidays = [];
    const countryCodes = [...new Set(storedEvents.map((event) => event.countryCode).filter(Boolean))];
    const eventDates = storedEvents.map((event) => event.localDate || event.startAt.toISOString().slice(0, 10)).sort();
    if (countryCodes.length && eventDates.length) {
      try {
        holidays = await PublicHoliday.find({
          countryCode: { $in: countryCodes },
          date: { $gte: new Date(`${eventDates[0]}T00:00:00.000Z`), $lte: new Date(`${eventDates.at(-1)}T23:59:59.999Z`) },
          $or: [{ global: true }, { counties: { $exists: false } }, { counties: { $size: 0 } }]
        }).select({ countryCode: 1, date: 1, name: 1, localName: 1, global: 1, _id: 0 }).lean().maxTimeMS(1_500);
      } catch (error) {
        console.warn(JSON.stringify({ level: 'warn', message: 'Holiday overlay query failed', error: safeMongoError(error) }));
      }
    }
    const holidaysByDate = new Map();
    for (const holiday of holidays) {
      const dateKey = `${holiday.countryCode}:${holiday.date.toISOString().slice(0, 10)}`;
      holidaysByDate.set(dateKey, [...(holidaysByDate.get(dateKey) || []), { name: holiday.name, localName: holiday.localName, global: holiday.global }]);
    }
    const events = storedEvents.map((event) => {
      const localDate = event.localDate || event.startAt.toISOString().slice(0, 10);
      const day = new Date(`${localDate}T00:00:00.000Z`).getUTCDay();
      return {
        ...event,
        localDate,
        status: getFixtureStatus(event),
        calendarMarkers: { weekend: day === 0 || day === 6, holidays: holidaysByDate.get(`${event.countryCode}:${localDate}`) || [] }
      };
    });
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ events, source: 'mongodb', updatedAt: latest?.fetchedAt || null }));
  } catch (error) {
    console.warn(JSON.stringify({ level: 'warn', message: 'Calendar query failed', error: safeMongoError(error) }));
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ events: [], source: 'stale', updatedAt: null }));
  }
}

async function getNewsSignals(url, response) {
  const limitValue = url.searchParams.get('limit') || '100';
  const limit = Number(limitValue);
  if (!/^\d+$/.test(limitValue) || limit < 1 || limit > 100) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'limit must be an integer from 1 to 100' }));
    return;
  }

  const country = url.searchParams.get('country')?.trim().toUpperCase();
  if (country && !/^[A-Z]{2}$/.test(country)) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'country must be an ISO-2 code' }));
    return;
  }

  const sport = url.searchParams.get('sport')?.trim();
  if (sport && (sport.length > 40 || /[<>]/.test(sport))) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'sport must be 40 characters or fewer' }));
    return;
  }

  const from = parseCalendarDate(url.searchParams.get('from'), 'from');
  const to = parseCalendarDate(url.searchParams.get('to'), 'to');
  if (from?.error || to?.error) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: from?.error || to?.error }));
    return;
  }

  const now = new Date();
  const defaultFrom = new Date(now.getTime() - 2 * 86_400_000);
  const startAt = from || new Date(Date.UTC(defaultFrom.getUTCFullYear(), defaultFrom.getUTCMonth(), defaultFrom.getUTCDate()));
  const endAt = to ? new Date(to.getTime() + 86_400_000) : now;
  if (startAt >= endAt || endAt.getTime() - startAt.getTime() > 90 * 86_400_000) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'date range must be ordered and no longer than 90 days' }));
    return;
  }

  if (mongoState !== 'connected') {
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ signals: [], source: 'unavailable', updatedAt: null }));
    return;
  }

  try {
    const filter = { signalDate: { $gte: startAt, $lt: endAt } };
    if (country) filter.countryCode = country;
    if (sport) filter.sport = new RegExp(`^${sport.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    const signals = await NewsSignal.find(filter)
      .select({ _id: 0, source: 1, eventSourceId: 1, eventName: 1, sport: 1, league: 1, country: 1, countryCode: 1, sourceCountryCode: 1, homeTeam: 1, awayTeam: 1, eventStartAt: 1, signalDate: 1, windowStart: 1, windowEnd: 1, windowHours: 1, articleCount: 1, previousArticleCount: 1, articleDelta: 1, changePercent: 1, baselineMean: 1, baselineDays: 1, volumeZScore: 1, fetchedAt: 1 })
      .sort({ signalDate: -1, fetchedAt: -1 })
      .limit(limit)
      .lean()
      .maxTimeMS(2_000);
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ signals, source: 'mongodb', updatedAt: signals[0]?.fetchedAt || null }));
  } catch (error) {
    console.warn(JSON.stringify({ level: 'warn', message: 'News signal query failed', error: safeMongoError(error) }));
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ signals: [], source: 'stale', updatedAt: null }));
  }
}

async function getContextSignals(url, response) {
  const limitValue = url.searchParams.get('limit') || '100';
  const limit = Number(limitValue);
  if (!/^\d+$/.test(limitValue) || limit < 1 || limit > 100) {
    jsonResponse(response, 400, { error: 'limit must be an integer from 1 to 100' });
    return;
  }
  const filter = {};
  const country = url.searchParams.get('country')?.trim().toUpperCase();
  if (country && !/^[A-Z]{2}$/.test(country)) {
    jsonResponse(response, 400, { error: 'country must be an ISO-2 code' });
    return;
  }
  if (country) filter.countryCode = country;
  for (const key of ['source', 'signalType']) {
    const value = url.searchParams.get(key)?.trim();
    if (value) filter[key] = value.slice(0, 40);
  }
  if (mongoState !== 'connected') {
    jsonResponse(response, 200, { signals: [], source: 'unavailable', updatedAt: null });
    return;
  }
  try {
    const signals = await ContextSignal.find(filter).select({ _id: 0 }).sort({ signalAt: -1 }).limit(limit).lean().maxTimeMS(2_000);
    jsonResponse(response, 200, { signals, source: 'mongodb', updatedAt: signals[0]?.signalAt || null });
  } catch (error) {
    console.warn(JSON.stringify({ level: 'warn', message: 'Context signal query failed', error: safeMongoError(error) }));
    jsonResponse(response, 200, { signals: [], source: 'stale', updatedAt: null });
  }
}

async function getOddsMovements(url, response) {
  const limitValue = url.searchParams.get('limit') || '100';
  const limit = Number(limitValue);
  if (!/^\d+$/.test(limitValue) || limit < 1 || limit > 100) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'limit must be an integer from 1 to 100' }));
    return;
  }
  const country = url.searchParams.get('country')?.trim().toUpperCase();
  if (country && !/^[A-Z]{2}$/.test(country)) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'country must be an ISO-2 code' }));
    return;
  }
  const sport = url.searchParams.get('sport')?.trim();
  if (sport && (sport.length > 40 || /[<>]/.test(sport))) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'sport must be 40 characters or fewer' }));
    return;
  }
  if (mongoState !== 'connected') {
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ movements: [], source: 'unavailable', updatedAt: null }));
    return;
  }
  try {
    const filter = { snapshotAt: { $gte: new Date(Date.now() - 3 * 86_400_000) } };
    if (country) filter.countryCode = country;
    if (sport) filter.sport = new RegExp(`^${sport.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    const records = await OddsSnapshot.find(filter)
      .select({ _id: 0, calendarEventSourceId: 1, oddsEventId: 1, eventName: 1, homeTeam: 1, awayTeam: 1, sport: 1, league: 1, countryCode: 1, bookmakerTitle: 1, outcomeName: 1, price: 1, previousPrice: 1, changePercent: 1, snapshotAt: 1, eventStartAt: 1 })
      .sort({ snapshotAt: -1 })
      .limit(3000).lean().maxTimeMS(2_000);
    const byEvent = new Map();
    for (const record of records) {
      const eventId = record.calendarEventSourceId;
      if (!eventId) continue;
      if (!byEvent.has(eventId)) byEvent.set(eventId, { calendarEventSourceId: eventId, oddsEventId: record.oddsEventId, eventName: record.eventName, homeTeam: record.homeTeam, awayTeam: record.awayTeam, sport: record.sport, league: record.league, countryCode: record.countryCode, eventStartAt: record.eventStartAt, snapshotAt: record.snapshotAt, outcomes: new Map(), bookmakers: new Set() });
      const event = byEvent.get(eventId);
      event.bookmakers.add(record.bookmakerTitle);
      if (record.snapshotAt > event.snapshotAt) event.snapshotAt = record.snapshotAt;
      if (!event.outcomes.has(record.outcomeName)) event.outcomes.set(record.outcomeName, { outcomeName: record.outcomeName, latestPrice: record.price, changes: [], prices: [], books: new Set() });
      const outcome = event.outcomes.get(record.outcomeName);
      const bookKey = `${record.outcomeName}:${record.bookmakerTitle}`;
      if (!outcome.books.has(bookKey)) {
        outcome.books.add(bookKey);
        outcome.prices.push(record.price);
        if (Number.isFinite(record.changePercent)) outcome.changes.push(record.changePercent);
      }
    }
    const movements = [...byEvent.values()].map((event) => {
      const outcomes = [...event.outcomes.values()].map((outcome) => {
        const sorted = outcome.changes.sort((a, b) => a - b);
        const middle = Math.floor(sorted.length / 2);
        const medianChangePercent = sorted.length ? (sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2) : null;
        const sortedPrices = outcome.prices.sort((a, b) => a - b);
        return { outcome: outcome.outcomeName, medianPrice: sortedPrices.length ? sortedPrices[Math.floor(sortedPrices.length / 2)] : null, medianChangePercent, bookmakerCount: outcome.prices.length };
      });
      const moving = outcomes.filter((outcome) => outcome.medianChangePercent !== null).sort((a, b) => Math.abs(b.medianChangePercent) - Math.abs(a.medianChangePercent))[0] || null;
      return { ...event, outcomes, strongestMove: moving, bookmakerCount: event.bookmakers.size };
    }).sort((a, b) => new Date(a.eventStartAt) - new Date(b.eventStartAt)).slice(0, limit).map(({ outcomes, bookmakers, ...event }) => ({ ...event, outcomes }));
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ movements, source: 'mongodb', updatedAt: records[0]?.snapshotAt || null }));
  } catch (error) {
    console.warn(JSON.stringify({ level: 'warn', message: 'Odds movement query failed', error: safeMongoError(error) }));
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ movements: [], source: 'stale', updatedAt: null }));
  }
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

async function getHypeIndex(url, response) {
  const limitValue = url.searchParams.get('limit') || '100';
  const limit = Number(limitValue);
  if (!/^\d+$/.test(limitValue) || limit < 1 || limit > 100) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'limit must be an integer from 1 to 100' }));
    return;
  }
  const country = url.searchParams.get('country')?.trim().toUpperCase();
  if (country && !/^[A-Z]{2}$/.test(country)) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'country must be an ISO-2 code' }));
    return;
  }
  if (mongoState !== 'connected') {
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ events: [], source: 'unavailable', updatedAt: null }));
    return;
  }

  try {
    const now = new Date();
    const eventFilter = { startAt: { $gte: now, $lte: new Date(now.getTime() + 30 * 86_400_000) } };
    if (country) eventFilter.countryCode = country;
    const events = await CalendarEvent.find(eventFilter)
      .select({ _id: 0, sourceEventId: 1, eventName: 1, sport: 1, league: 1, country: 1, countryCode: 1, homeTeam: 1, awayTeam: 1, startAt: 1 })
      .sort({ startAt: 1 }).limit(limit).lean().maxTimeMS(2_000);
    const eventIds = events.map((event) => event.sourceEventId);
    if (!eventIds.length) {
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ events: [], source: 'mongodb', updatedAt: null, methodology: { version: 2, availableComponents: ['news', 'wikipedia', 'odds'] } }));
      return;
    }
    const [news, odds, audience] = await Promise.all([
      NewsSignal.find({ source: 'gdelt', eventSourceId: { $in: eventIds }, signalDate: { $gte: new Date(now.getTime() - 8 * 86_400_000) } })
        .select({ _id: 0, eventSourceId: 1, articleCount: 1, changePercent: 1, volumeZScore: 1, baselineDays: 1, fetchedAt: 1, signalDate: 1 })
        .sort({ signalDate: -1 }).limit(eventIds.length * 8).lean().maxTimeMS(2_000),
      OddsSnapshot.find({ calendarEventSourceId: { $in: eventIds }, snapshotAt: { $gte: new Date(now.getTime() - 3 * 86_400_000) } })
        .select({ _id: 0, calendarEventSourceId: 1, bookmakerKey: 1, outcomeName: 1, changePercent: 1, snapshotAt: 1 })
        .sort({ snapshotAt: -1 }).limit(eventIds.length * 200).lean().maxTimeMS(2_000),
      AudienceInterest.find({ source: 'wikipedia', eventSourceId: { $in: eventIds }, signalDate: { $gte: new Date(now.getTime() - 8 * 86_400_000) } })
        .select({ _id: 0, eventSourceId: 1, pageviews: 1, changePercent: 1, volumeZScore: 1, baselineDays: 1, fetchedAt: 1, signalDate: 1, homePageTitle: 1, awayPageTitle: 1 })
        .sort({ signalDate: -1 }).limit(eventIds.length * 8).lean().maxTimeMS(2_000)
    ]);
    const newsByEvent = new Map();
    for (const signal of news) if (!newsByEvent.has(signal.eventSourceId)) newsByEvent.set(signal.eventSourceId, signal);
    const audienceByEvent = new Map();
    for (const signal of audience) if (!audienceByEvent.has(signal.eventSourceId)) audienceByEvent.set(signal.eventSourceId, signal);
    const oddsByEvent = new Map();
    for (const record of odds) {
      if (!oddsByEvent.has(record.calendarEventSourceId)) oddsByEvent.set(record.calendarEventSourceId, new Map());
      const eventRecords = oddsByEvent.get(record.calendarEventSourceId);
      const key = `${record.outcomeName}:${record.bookmakerKey}`;
      if (!eventRecords.has(key)) eventRecords.set(key, record);
    }

    const result = events.map((event) => {
      const newsSignal = newsByEvent.get(event.sourceEventId);
      let newsScore = null;
      let newsBasis = null;
      if (Number.isFinite(newsSignal?.volumeZScore)) {
        newsScore = Math.round(clamp(50 + newsSignal.volumeZScore * 15, 0, 100));
        newsBasis = '7-day z-score';
      } else if (Number.isFinite(newsSignal?.changePercent)) {
        newsScore = Math.round(clamp(50 + clamp(newsSignal.changePercent, -200, 200) * 0.25, 0, 100));
        newsBasis = 'day-over-day change';
      }

      const audienceSignal = audienceByEvent.get(event.sourceEventId);
      let audienceScore = null;
      let audienceBasis = null;
      if (Number.isFinite(audienceSignal?.volumeZScore)) {
        audienceScore = Math.round(clamp(50 + audienceSignal.volumeZScore * 15, 0, 100));
        audienceBasis = '7-day z-score';
      } else if (Number.isFinite(audienceSignal?.changePercent)) {
        audienceScore = Math.round(clamp(50 + clamp(audienceSignal.changePercent, -200, 200) * 0.25, 0, 100));
        audienceBasis = 'day-over-day change';
      }

      const latestOdds = [...(oddsByEvent.get(event.sourceEventId)?.values() || [])];
      const outcomeChanges = new Map();
      for (const record of latestOdds) {
        if (!Number.isFinite(record.changePercent)) continue;
        if (!outcomeChanges.has(record.outcomeName)) outcomeChanges.set(record.outcomeName, []);
        outcomeChanges.get(record.outcomeName).push(record.changePercent);
      }
      const strongestOdds = [...outcomeChanges.entries()]
        .map(([outcome, changes]) => ({ outcome, medianChangePercent: median(changes), bookmakerCount: changes.length }))
        .sort((a, b) => Math.abs(b.medianChangePercent) - Math.abs(a.medianChangePercent))[0] || null;
      const oddsScore = strongestOdds ? Math.round(clamp(50 + Math.abs(strongestOdds.medianChangePercent) * 5, 0, 100)) : null;
      const components = [newsScore, audienceScore, oddsScore].filter(Number.isFinite);
      const score = components.length ? Math.round(components.reduce((sum, value) => sum + value, 0) / components.length) : null;
      const coverage = { available: components.length, total: 3 };
      return {
        ...event,
        score,
        coverage,
        status: components.length === 3 ? 'full' : components.length ? 'partial' : 'waiting',
        components: {
          news: { score: newsScore, articleCount: newsSignal?.articleCount ?? null, basis: newsBasis, baselineDays: newsSignal?.baselineDays ?? 0, updatedAt: newsSignal?.fetchedAt ?? null },
          wikipedia: { score: audienceScore, pageviews: audienceSignal?.pageviews ?? null, basis: audienceBasis, baselineDays: audienceSignal?.baselineDays ?? 0, homePageTitle: audienceSignal?.homePageTitle ?? null, awayPageTitle: audienceSignal?.awayPageTitle ?? null, updatedAt: audienceSignal?.fetchedAt ?? null },
          odds: { score: oddsScore, strongestOutcome: strongestOdds?.outcome ?? null, medianChangePercent: strongestOdds?.medianChangePercent ?? null, bookmakerCount: strongestOdds?.bookmakerCount ?? 0 }
        }
      };
    });
    const updatedAt = [...news.map((item) => item.fetchedAt), ...audience.map((item) => item.fetchedAt), ...odds.map((item) => item.snapshotAt)].sort((a, b) => b - a)[0] || null;
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ events: result, source: 'mongodb', updatedAt, methodology: { version: 2, formula: 'mean of available news, Wikipedia pageview, and odds component scores', components: { news: '50 + 15 × volume z-score; otherwise 50 + 0.25 × day-over-day percent change', wikipedia: '50 + 15 × volume z-score; otherwise 50 + 0.25 × day-over-day percent change', odds: '50 + 5 × absolute median bookmaker odds change percent for the strongest-moving h2h outcome' } } }));
  } catch (error) {
    console.warn(JSON.stringify({ level: 'warn', message: 'Hype index query failed', error: safeMongoError(error) }));
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ events: [], source: 'stale', updatedAt: null }));
  }
}

function normalizedSignalScore(signal) {
  if (Number.isFinite(signal?.volumeZScore)) return Math.round(clamp(50 + signal.volumeZScore * 15, 0, 100));
  if (Number.isFinite(signal?.changePercent)) return Math.round(clamp(50 + clamp(signal.changePercent, -200, 200) * 0.25, 0, 100));
  return null;
}

async function getCampaignWindows(url, response) {
  const daysValue = url.searchParams.get('days') || '30';
  const days = Number(daysValue);
  if (!/^\d+$/.test(daysValue) || days < 1 || days > 90) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'days must be an integer from 1 to 90' }));
    return;
  }
  const country = url.searchParams.get('country')?.trim().toUpperCase();
  if (country && !/^[A-Z]{2}$/.test(country)) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'country must be an ISO-2 code' }));
    return;
  }
  const sport = url.searchParams.get('sport')?.trim();
  if (sport && (sport.length > 40 || /[<>]/.test(sport))) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'sport must be 40 characters or fewer' }));
    return;
  }
  const league = url.searchParams.get('league')?.trim();
  if (league && (league.length > 100 || /[<>]/.test(league))) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'league must be 100 characters or fewer' }));
    return;
  }
  if (mongoState !== 'connected') {
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ windows: [], source: 'unavailable', updatedAt: null }));
    return;
  }

  try {
    const now = new Date();
    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const dateEnd = new Date(from.getTime() + days * 86_400_000);
    const eventEnd = new Date(now.getTime() + days * 86_400_000);
    const filter = { startAt: { $gte: now, $lt: eventEnd } };
    if (country) filter.countryCode = country;
    if (sport) filter.sport = new RegExp(`^${sport.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    if (league) filter.league = league;
    const events = await CalendarEvent.find(filter).select({ _id: 0, sourceEventId: 1, eventName: 1, sport: 1, league: 1, country: 1, countryCode: 1, startAt: 1, localDate: 1, fetchedAt: 1 }).sort({ startAt: 1 }).limit(500).lean().maxTimeMS(2_000);
    const geoCodes = [...new Set(events.map((event) => event.countryCode).filter(Boolean))];
    const [holidays, news, audience, odds] = await Promise.all([
      geoCodes.length ? PublicHoliday.find({ countryCode: { $in: geoCodes }, date: { $gte: from, $lt: dateEnd }, $or: [{ global: true }, { counties: { $exists: false } }, { counties: { $size: 0 } }] }).select({ _id: 0, countryCode: 1, date: 1, name: 1, localName: 1 }).lean().maxTimeMS(2_000) : [],
      events.length ? NewsSignal.find({ source: 'gdelt', eventSourceId: { $in: events.map((event) => event.sourceEventId) }, signalDate: { $gte: new Date(now.getTime() - 8 * 86_400_000) } }).select({ _id: 0, eventSourceId: 1, volumeZScore: 1, changePercent: 1, fetchedAt: 1 }).sort({ signalDate: -1 }).limit(4000).lean().maxTimeMS(2_000) : [],
      events.length ? AudienceInterest.find({ source: 'wikipedia', eventSourceId: { $in: events.map((event) => event.sourceEventId) }, signalDate: { $gte: new Date(now.getTime() - 8 * 86_400_000) } }).select({ _id: 0, eventSourceId: 1, volumeZScore: 1, changePercent: 1, fetchedAt: 1 }).sort({ signalDate: -1 }).limit(4000).lean().maxTimeMS(2_000) : [],
      events.length ? OddsSnapshot.find({ calendarEventSourceId: { $in: events.map((event) => event.sourceEventId) }, snapshotAt: { $gte: new Date(now.getTime() - 3 * 86_400_000) } }).select({ _id: 0, calendarEventSourceId: 1, bookmakerKey: 1, outcomeName: 1, changePercent: 1, snapshotAt: 1 }).sort({ snapshotAt: -1 }).limit(10_000).lean().maxTimeMS(2_000) : []
    ]);
    const latestByEvent = (items, key) => {
      const map = new Map();
      for (const item of items) if (!map.has(item[key])) map.set(item[key], item);
      return map;
    };
    const newsMap = latestByEvent(news, 'eventSourceId');
    const audienceMap = latestByEvent(audience, 'eventSourceId');
    const oddsMap = new Map();
    for (const record of odds) {
      if (!oddsMap.has(record.calendarEventSourceId)) oddsMap.set(record.calendarEventSourceId, new Map());
      const key = `${record.outcomeName}:${record.bookmakerKey}`;
      if (!oddsMap.get(record.calendarEventSourceId).has(key)) oddsMap.get(record.calendarEventSourceId).set(key, record);
    }
    const holidayMap = new Map();
    for (const holiday of holidays) {
      const key = `${holiday.countryCode}:${holiday.date.toISOString().slice(0, 10)}`;
      holidayMap.set(key, [...(holidayMap.get(key) || []), holiday.localName || holiday.name]);
    }
    const daily = new Map();
    const addReasonDay = (code, name, date) => {
      const key = `${code}:${date}`;
      if (!daily.has(key)) daily.set(key, { countryCode: code, country: name || code, date, events: [], holidays: holidayMap.get(key) || [] });
      return daily.get(key);
    };
    for (const event of events) {
      const date = event.localDate || event.startAt.toISOString().slice(0, 10);
      const eventDate = Date.parse(`${date}T00:00:00Z`);
      for (const offset of [-1, 0, 1]) {
        const windowDate = new Date(eventDate + offset * 86_400_000).toISOString().slice(0, 10);
        if (windowDate >= from.toISOString().slice(0, 10) && windowDate < dateEnd.toISOString().slice(0, 10)) {
          addReasonDay(event.countryCode || 'XX', event.country, windowDate);
        }
      }
      addReasonDay(event.countryCode || 'XX', event.country, date).events.push(event);
    }
    for (const holiday of holidays) {
      const date = holiday.date.toISOString().slice(0, 10);
      const day = addReasonDay(holiday.countryCode, events.find((event) => event.countryCode === holiday.countryCode)?.country, date);
      if (!day.holidays.includes(holiday.localName || holiday.name)) day.holidays.push(holiday.localName || holiday.name);
    }
    const groups = new Map();
    for (const day of [...daily.values()].sort((a, b) => a.countryCode.localeCompare(b.countryCode) || a.date.localeCompare(b.date))) {
      const previous = groups.get(day.countryCode)?.at(-1);
      const dateMs = Date.parse(`${day.date}T00:00:00Z`);
      if (previous && dateMs <= Date.parse(`${previous.to}T00:00:00Z`) + 86_400_000) {
        previous.to = day.date;
        previous.days.push(day);
      } else {
        if (!groups.has(day.countryCode)) groups.set(day.countryCode, []);
        groups.get(day.countryCode).push({ countryCode: day.countryCode, country: day.country, from: day.date, to: day.date, days: [day] });
      }
    }
    const windows = [];
    for (const geoWindows of groups.values()) for (const window of geoWindows) {
      const windowEvents = window.days.flatMap((day) => day.events);
      const componentScores = [];
      const componentCounts = { news: 0, wikipedia: 0, odds: 0 };
      const eventScores = [];
      for (const event of windowEvents) {
        const eventNews = newsMap.get(event.sourceEventId);
        const eventAudience = audienceMap.get(event.sourceEventId);
        const eventOdds = [...(oddsMap.get(event.sourceEventId)?.values() || [])];
        const changes = new Map();
        for (const record of eventOdds) {
          if (!Number.isFinite(record.changePercent)) continue;
          if (!changes.has(record.outcomeName)) changes.set(record.outcomeName, []);
          changes.get(record.outcomeName).push(record.changePercent);
        }
        const strongest = [...changes.values()].map(median).sort((a, b) => Math.abs(b) - Math.abs(a))[0];
        const values = [normalizedSignalScore(eventNews), normalizedSignalScore(eventAudience), Number.isFinite(strongest) ? Math.round(clamp(50 + Math.abs(strongest) * 5, 0, 100)) : null];
        values.forEach((value, index) => {
          if (!Number.isFinite(value)) return;
          componentScores.push(value);
          componentCounts[['news', 'wikipedia', 'odds'][index]] += 1;
        });
        const available = values.filter(Number.isFinite);
        if (available.length) eventScores.push(available.reduce((sum, value) => sum + value, 0) / available.length);
      }
      const fixtureCount = windowEvents.length;
      const holidaysInWindow = [...new Set(window.days.flatMap((day) => day.holidays))];
      const weekendDays = window.days.filter((day) => [0, 6].includes(new Date(`${day.date}T00:00:00Z`).getUTCDay())).length;
      const signalsScore = componentScores.length ? componentScores.reduce((sum, value) => sum + value, 0) / componentScores.length : 50;
      const calendarLift = Math.min(fixtureCount * 8, 24) + (holidaysInWindow.length ? 10 : 0) + (weekendDays ? 5 : 0);
      const score = Math.round(clamp((componentScores.length ? signalsScore * 0.75 + 50 * 0.25 : 45) + calendarLift, 0, 100));
      const reasons = [];
      if (fixtureCount) reasons.push(`${fixtureCount} scheduled fixture${fixtureCount === 1 ? '' : 's'}`);
      if (holidaysInWindow.length) reasons.push(`Public holiday: ${holidaysInWindow.join(', ')}`);
      if (weekendDays) reasons.push('Includes a weekend day');
      const aboveBaseline = Object.entries(componentCounts).filter(([, count]) => count).map(([name]) => name);
      if (aboveBaseline.length) {
        const signalDirection = signalsScore >= 55 ? 'above neutral' : signalsScore <= 45 ? 'below neutral' : 'near neutral';
        reasons.push(`Signals ${signalDirection} (${aboveBaseline.join(', ')})`);
      }
      windows.push({ countryCode: window.countryCode, country: window.country, from: window.from, to: window.to, score, eventCount: fixtureCount, events: windowEvents.map((event) => ({ eventName: event.eventName, sport: event.sport, league: event.league, startAt: event.startAt })), holidays: holidaysInWindow, reasons, coverage: { available: componentScores.length, total: windowEvents.length * 3, components: componentCounts, calendar: true, holidayRecords: window.days.filter((day) => day.holidays.length).length, days: window.days.length } });
    }
    windows.sort((a, b) => b.score - a.score || a.from.localeCompare(b.from));
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ windows: windows.slice(0, 50), source: 'mongodb', updatedAt: [...news.map((item) => item.fetchedAt), ...audience.map((item) => item.fetchedAt), ...odds.map((item) => item.snapshotAt), ...events.map((item) => item.fetchedAt)].filter(Boolean).sort((a, b) => b - a)[0] || null, days, methodology: 'Each fixture contributes a one-day-before through one-day-after window. Public market-signal average contributes 75% plus calendar context from fixtures (up to 24 points), holidays (10), and weekend (5); missing signals use a neutral calendar-only baseline.' }));
  } catch (error) {
    console.warn(JSON.stringify({ level: 'warn', message: 'Campaign windows query failed', error: safeMongoError(error) }));
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ windows: [], source: 'stale', updatedAt: null }));
  }
}

async function getHypeHistory(url, response) {
  const daysValue = url.searchParams.get('days') || '30';
  const days = Number(daysValue);
  if (!/^\d+$/.test(daysValue) || days < 1 || days > 90) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'days must be an integer from 1 to 90' }));
    return;
  }
  const sport = url.searchParams.get('sport')?.trim();
  if (sport && (sport.length > 40 || /[<>]/.test(sport))) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'sport must be 40 characters or fewer' }));
    return;
  }
  const league = url.searchParams.get('league')?.trim();
  if (league && (league.length > 100 || /[<>]/.test(league))) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'league must be 100 characters or fewer' }));
    return;
  }
  const region = url.searchParams.get('region') || 'Global';
  const regionCountries = { Europe: ['DE', 'ES'], 'North America': ['US'], 'United Kingdom': ['GB'] };
  const isCountryCode = /^[A-Z]{2}$/.test(region);
  if (region !== 'Global' && !isCountryCode && !regionCountries[region]) {
    response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'region must be Global or an ISO-2 country code' }));
    return;
  }
  if (mongoState !== 'connected') {
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ points: [], source: 'unavailable', updatedAt: null }));
    return;
  }
  try {
    const now = new Date();
    const startAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days + 1));
    const endAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    const countries = isCountryCode ? [region] : regionCountries[region];
    const commonFilter = {};
    if (sport) commonFilter.sport = new RegExp(`^${sport.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
    if (league) commonFilter.league = league;
    if (countries) commonFilter.countryCode = { $in: countries };
    const [news, audience, odds] = await Promise.all([
      NewsSignal.find({ source: 'gdelt', signalDate: { $gte: startAt, $lt: endAt }, ...commonFilter })
        .select({ _id: 0, eventSourceId: 1, signalDate: 1, volumeZScore: 1, changePercent: 1 })
        .sort({ signalDate: 1 }).limit(10_000).lean().maxTimeMS(2_000),
      AudienceInterest.find({ source: 'wikipedia', signalDate: { $gte: startAt, $lt: endAt }, ...commonFilter })
        .select({ _id: 0, eventSourceId: 1, signalDate: 1, volumeZScore: 1, changePercent: 1 })
        .sort({ signalDate: 1 }).limit(10_000).lean().maxTimeMS(2_000),
      OddsSnapshot.find({ snapshotAt: { $gte: startAt, $lt: endAt }, ...commonFilter })
        .select({ _id: 0, calendarEventSourceId: 1, snapshotAt: 1, bookmakerKey: 1, outcomeName: 1, changePercent: 1 })
        .sort({ snapshotAt: 1 }).limit(30_000).lean().maxTimeMS(2_000)
    ]);

    const timeline = new Map();
    const eventDay = (date, id) => {
      if (!date || !id) return null;
      const dateKey = new Date(date).toISOString().slice(0, 10);
      if (!timeline.has(dateKey)) timeline.set(dateKey, new Map());
      const events = timeline.get(dateKey);
      if (!events.has(id)) events.set(id, { news: null, wikipedia: null, oddsSnapshots: new Map() });
      return events.get(id);
    };
    for (const signal of news) {
      const entry = eventDay(signal.signalDate, signal.eventSourceId);
      if (entry) entry.news = normalizedSignalScore(signal);
    }
    for (const signal of audience) {
      const entry = eventDay(signal.signalDate, signal.eventSourceId);
      if (entry) entry.wikipedia = normalizedSignalScore(signal);
    }
    for (const record of odds) {
      const entry = eventDay(record.snapshotAt, record.calendarEventSourceId);
      if (!entry || !Number.isFinite(record.changePercent)) continue;
      const snapshotKey = new Date(record.snapshotAt).toISOString();
      if (!entry.oddsSnapshots.has(snapshotKey)) entry.oddsSnapshots.set(snapshotKey, new Map());
      const outcomes = entry.oddsSnapshots.get(snapshotKey);
      if (!outcomes.has(record.outcomeName)) outcomes.set(record.outcomeName, new Map());
      outcomes.get(record.outcomeName).set(record.bookmakerKey, record.changePercent);
    }

    const sums = new Map();
    for (const [date, events] of timeline) {
      const point = { date, scoreTotal: 0, events: 0, fullCoverage: 0, signals: { news: 0, wikipedia: 0, odds: 0 } };
      for (const event of events.values()) {
        const snapshots = [...event.oddsSnapshots.entries()].sort(([a], [b]) => a.localeCompare(b));
        const latestSnapshot = snapshots.at(-1)?.[1];
        const outcomeScores = latestSnapshot ? [...latestSnapshot.values()].map((changes) => {
          const change = median(changes);
          return { change, score: Math.round(clamp(50 + Math.abs(change) * 5, 0, 100)) };
        }) : [];
        const strongestOdds = outcomeScores.sort((a, b) => Math.abs(b.change) - Math.abs(a.change))[0]?.score ?? null;
        const components = [event.news, event.wikipedia, strongestOdds].filter(Number.isFinite);
        if (!components.length) continue;
        point.scoreTotal += components.reduce((sum, score) => sum + score, 0) / components.length;
        point.events += 1;
        if (components.length === 3) point.fullCoverage += 1;
        if (Number.isFinite(event.news)) point.signals.news += 1;
        if (Number.isFinite(event.wikipedia)) point.signals.wikipedia += 1;
        if (Number.isFinite(strongestOdds)) point.signals.odds += 1;
      }
      if (point.events) sums.set(date, { ...point, score: Math.round(point.scoreTotal / point.events) });
    }
    const points = [...sums.values()].sort((a, b) => a.date.localeCompare(b.date)).map(({ scoreTotal, ...point }) => point);
    const updatedAt = [...news.map((item) => item.signalDate), ...audience.map((item) => item.signalDate), ...odds.map((item) => item.snapshotAt)].sort((a, b) => b - a)[0] || null;
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ points, source: 'mongodb', updatedAt, days, region, sport: sport || null, granularity: 'day' }));
  } catch (error) {
    console.warn(JSON.stringify({ level: 'warn', message: 'Hype history query failed', error: safeMongoError(error) }));
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ points: [], source: 'stale', updatedAt: null }));
  }
}

async function sendMailjet({ to, subject, text, html, replyTo }) {
  const apiKey = process.env.MAILJET_API_KEY?.trim();
  const secretKey = process.env.MAILJET_SECRET_KEY?.trim();
  const fromEmail = process.env.MAILJET_FROM_EMAIL?.trim();
  if (!apiKey || !secretKey || !fromEmail) {
    throw new Error('Mailjet environment variables are not configured');
  }
  const response = await fetch('https://api.mailjet.com/v3.1/send', {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${Buffer.from(`${apiKey}:${secretKey}`).toString('base64')}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      Messages: [{
        From: { Email: fromEmail, Name: process.env.MAILJET_FROM_NAME?.trim() || 'ArenaScope' },
        To: [{ Email: to }],
        ...(replyTo ? { ReplyTo: { Email: replyTo } } : {}),
        Subject: subject,
        TextPart: text,
        HTMLPart: html
      }]
    })
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Mailjet returned ${response.status}: ${detail.slice(0, 300)}`);
  }
  return response.json();
}

function verificationUrl(token) {
  const base = (process.env.APP_URL?.trim() || `http://${process.env.HOST || 'localhost'}:${process.env.PORT || 3000}`).replace(/\/+$/, '');
  return `${base}/api/auth/verify?token=${encodeURIComponent(token)}`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
}

async function handleFeedback(request, response) {
  try {
    const body = await readJsonBody(request);
    let email = String(body.email || '').trim().toLowerCase();
    let name = null;
    if (mongoState === 'connected') {
      const user = await getAuthenticatedUser(request);
      if (user) {
        email = user.email;
        name = user.name;
      }
    }
    const message = String(body.message || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      jsonResponse(response, 400, { error: 'Enter a valid email address' });
      return;
    }
    if (!message || message.length > 5000) {
      jsonResponse(response, 400, { error: 'Message must contain from 1 to 5000 characters' });
      return;
    }
    const contactEmail = process.env.CONTACT_NOTIFICATION_EMAIL?.trim();
    if (!contactEmail) {
      jsonResponse(response, 503, { error: 'Feedback delivery is not configured' });
      return;
    }
    await sendMailjet({
      to: contactEmail,
      replyTo: email,
      subject: `ArenaScope feedback from ${email}`,
      text: `Feedback from ${name ? `${name} <${email}>` : email}\n\n${message}`,
      html: `<p><strong>Feedback from:</strong> ${name ? `${escapeHtml(name)} &lt;${escapeHtml(email)}&gt;` : escapeHtml(email)}</p><p>${escapeHtml(message).replace(/\r?\n/g, '<br>')}</p>`
    });
    jsonResponse(response, 200, { message: 'Feedback sent successfully.' });
  } catch (error) {
    if (error.statusCode) jsonResponse(response, error.statusCode, { error: error.message });
    else {
      console.error(JSON.stringify({ level: 'error', message: 'Feedback delivery failed', error: error.message }));
      jsonResponse(response, 502, { error: 'Could not send feedback' });
    }
  }
}

async function handleAuthSignup(request, response) {
  if (mongoState !== 'connected') {
    jsonResponse(response, 503, { error: 'User accounts are unavailable because MongoDB is disconnected' });
    return;
  }
  try {
    const body = await readJsonBody(request);
    const name = String(body.name || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const confirmation = String(body.passwordConfirmation || '');
    if (!name || name.length > 80) {
      jsonResponse(response, 400, { error: 'Name must contain from 1 to 80 characters' });
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      jsonResponse(response, 400, { error: 'Enter a valid email address' });
      return;
    }
    if (password.length < 8 || password.length > 128) {
      jsonResponse(response, 400, { error: 'Password must contain from 8 to 128 characters' });
      return;
    }
    if (password !== confirmation) {
      jsonResponse(response, 400, { error: 'Password confirmation does not match' });
      return;
    }
    if (await User.exists({ email })) {
      jsonResponse(response, 409, { error: 'An account with this email already exists' });
      return;
    }
    const salt = randomBytes(16).toString('hex');
    const verificationToken = randomBytes(32).toString('hex');
    const user = await User.create({
      name,
      email,
      passwordSalt: salt,
      passwordHash: passwordHash(password, salt),
      verificationTokenHash: hashToken(verificationToken),
      verificationExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000)
    });
    const link = verificationUrl(verificationToken);
    try {
      await sendMailjet({
        to: email,
        subject: 'Verify your ArenaScope account',
        text: `Hello ${name},\n\nVerify your ArenaScope account: ${link}\n\nThis link expires in 24 hours.`,
        html: `<p>Hello ${name},</p><p>Verify your ArenaScope account:</p><p><a href="${link}">Verify email</a></p><p>This link expires in 24 hours.</p>`
      });
      jsonResponse(response, 201, { message: 'Account created. Check your email and verify the account before signing in.' });
    } catch (error) {
      console.error(JSON.stringify({ level: 'error', message: 'Verification email delivery failed', userId: String(user._id), error: error.message }));
      jsonResponse(response, 201, { message: 'Account created, but the verification email could not be sent. Please contact the administrator.' });
    }
  } catch (error) {
    if (error.statusCode) jsonResponse(response, error.statusCode, { error: error.message });
    else {
      console.warn(JSON.stringify({ level: 'warn', message: 'User signup failed', error: safeMongoError(error) }));
      jsonResponse(response, 500, { error: 'Could not create the account' });
    }
  }
}

async function handleAuthSignin(request, response) {
  if (mongoState !== 'connected') {
    jsonResponse(response, 503, { error: 'User accounts are unavailable because MongoDB is disconnected' });
    return;
  }
  try {
    const body = await readJsonBody(request);
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const user = await User.findOne({ email }).maxTimeMS(1_500);
    if (!user || !verifyPassword(password, user.passwordSalt, user.passwordHash)) {
      jsonResponse(response, 401, { error: 'Incorrect email or password' });
      return;
    }
    if (!user.verifiedAt) {
      jsonResponse(response, 403, { error: 'Verify your email address before signing in' });
      return;
    }
    const token = randomBytes(32).toString('hex');
    await AuthSession.create({
      sessionTokenHash: hashToken(token),
      userId: user._id,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS)
    });
    response.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Set-Cookie': sessionCookie(token)
    }).end(JSON.stringify({ user: publicUser(user) }));
  } catch (error) {
    if (error.statusCode) jsonResponse(response, error.statusCode, { error: error.message });
    else {
      console.warn(JSON.stringify({ level: 'warn', message: 'User sign-in failed', error: safeMongoError(error) }));
      jsonResponse(response, 500, { error: 'Could not sign in' });
    }
  }
}

async function handleAuthVerify(url, response) {
  if (mongoState !== 'connected') {
    jsonResponse(response, 503, { error: 'User verification is unavailable because MongoDB is disconnected' });
    return;
  }
  const token = url.searchParams.get('token') || '';
  if (!token) {
    jsonResponse(response, 400, { error: 'Verification token is missing' });
    return;
  }
  try {
    const user = await User.findOne({
      verificationTokenHash: hashToken(token),
      verificationExpiresAt: { $gt: new Date() }
    });
    if (!user) {
      jsonResponse(response, 400, { error: 'Verification link is invalid or has expired' });
      return;
    }
    if (!user.verifiedAt) {
      user.verifiedAt = new Date();
      user.verificationTokenHash = null;
      user.verificationExpiresAt = null;
      await user.save();
      const contactEmail = process.env.CONTACT_NOTIFICATION_EMAIL?.trim();
      if (contactEmail) {
        try {
          await sendMailjet({
            to: contactEmail,
            subject: 'A new ArenaScope user was verified',
            text: `A new user was verified.\nName: ${user.name}\nEmail: ${user.email}\nVerified at: ${user.verifiedAt.toISOString()}`,
            html: `<p>A new user was verified.</p><p><strong>Name:</strong> ${user.name}<br><strong>Email:</strong> ${user.email}<br><strong>Verified at:</strong> ${user.verifiedAt.toISOString()}</p>`
          });
        } catch (error) {
          console.error(JSON.stringify({ level: 'error', message: 'New-user notification email failed', userId: String(user._id), error: error.message }));
        }
      }
    }
    const page = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Email verified</title></head><body style="font-family:Arial,sans-serif;background:#101511;color:#edf1e8;display:grid;place-items:center;min-height:100vh;margin:0"><main style="text-align:center"><h1>Email verified</h1><p>You can now sign in to ArenaScope.</p><p><a href="/" style="color:#c8f169">Open ArenaScope</a></p></main></body></html>';
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(page);
  } catch (error) {
    console.warn(JSON.stringify({ level: 'warn', message: 'User verification failed', error: safeMongoError(error) }));
    jsonResponse(response, 500, { error: 'Could not verify the account' });
  }
}

async function handleAuthProfile(request, response, url) {
  if (mongoState !== 'connected') {
    jsonResponse(response, 503, { error: 'User accounts are unavailable because MongoDB is disconnected' });
    return;
  }
  const user = await getAuthenticatedUser(request);
  if (!user) {
    jsonResponse(response, 401, { error: 'Sign in to continue' });
    return;
  }
  if (url.pathname === '/api/auth/me') {
    jsonResponse(response, 200, { user: publicUser(user) });
    return;
  }
  if (url.pathname === '/api/auth/signout') {
    const token = parseCookies(request.headers.cookie)[SESSION_COOKIE];
    await AuthSession.deleteOne({ sessionTokenHash: hashToken(token) });
    response.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Set-Cookie': clearSessionCookie()
    }).end(JSON.stringify({ user: null }));
    return;
  }
  try {
    const body = await readJsonBody(request);
    const account = await User.findById(user._id);
    if (url.pathname === '/api/auth/profile') {
      const name = String(body.name || '').trim();
      if (!name || name.length > 80) {
        jsonResponse(response, 400, { error: 'Name must contain from 1 to 80 characters' });
        return;
      }
      account.name = name;
      await account.save();
    } else if (url.pathname === '/api/auth/password') {
      const currentPassword = String(body.currentPassword || '');
      const password = String(body.password || '');
      const confirmation = String(body.passwordConfirmation || '');
      if (!verifyPassword(currentPassword, account.passwordSalt, account.passwordHash)) {
        jsonResponse(response, 401, { error: 'Current password is incorrect' });
        return;
      }
      if (password.length < 8 || password.length > 128) {
        jsonResponse(response, 400, { error: 'New password must contain from 8 to 128 characters' });
        return;
      }
      if (password !== confirmation) {
        jsonResponse(response, 400, { error: 'Password confirmation does not match' });
        return;
      }
      account.passwordSalt = randomBytes(16).toString('hex');
      account.passwordHash = passwordHash(password, account.passwordSalt);
      await account.save();
    } else {
      jsonResponse(response, 404, { error: 'Not found' });
      return;
    }
    jsonResponse(response, 200, { user: publicUser(account) });
  } catch (error) {
    if (error.statusCode) jsonResponse(response, error.statusCode, { error: error.message });
    else {
      console.warn(JSON.stringify({ level: 'warn', message: 'Profile update failed', error: safeMongoError(error) }));
      jsonResponse(response, 500, { error: 'Could not update the account' });
    }
  }
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);

  if (url.pathname === '/api/health') {
    if (request.method !== 'GET') {
      response.writeHead(405, { Allow: 'GET' }).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ status: 'ok', service: 'arenascope', database: mongoState, mode: mongoState === 'connected' ? 'mongodb' : 'demo' }));
    return;
  }

  if (url.pathname === '/api/feedback') {
    if (request.method !== 'POST') {
      response.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    await handleFeedback(request, response);
    return;
  }

  if (url.pathname === '/api/auth/signup') {
    if (request.method !== 'POST') {
      response.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    await handleAuthSignup(request, response);
    return;
  }

  if (url.pathname === '/api/auth/signin') {
    if (request.method !== 'POST') {
      response.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    await handleAuthSignin(request, response);
    return;
  }

  if (url.pathname === '/api/auth/verify') {
    if (request.method !== 'GET') {
      response.writeHead(405, { Allow: 'GET' }).end();
      return;
    }
    await handleAuthVerify(url, response);
    return;
  }

  if (['/api/auth/me', '/api/auth/signout', '/api/auth/profile', '/api/auth/password'].includes(url.pathname)) {
    if (url.pathname === '/api/auth/me' && request.method === 'GET') {
      await handleAuthProfile(request, response, url);
      return;
    }
    if (url.pathname === '/api/auth/signout' && request.method === 'POST') {
      await handleAuthProfile(request, response, url);
      return;
    }
    if (['/api/auth/profile', '/api/auth/password'].includes(url.pathname) && request.method === 'PUT') {
      await handleAuthProfile(request, response, url);
      return;
    }
    response.writeHead(405, { Allow: 'GET, POST, PUT' }).end();
    return;
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }

  if (url.pathname === '/api/snapshot') {
    const snapshot = await getSnapshot();
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify(snapshot));
    return;
  }

  if (url.pathname === '/api/events') {
    await getCalendarEvents(url, response);
    return;
  }

  if (url.pathname === '/api/news-signals') {
    await getNewsSignals(url, response);
    return;
  }

  if (url.pathname === '/api/odds-movements') {
    await getOddsMovements(url, response);
    return;
  }

  if (url.pathname === '/api/context-signals') {
    await getContextSignals(url, response);
    return;
  }

  if (url.pathname === '/api/hype-index') {
    await getHypeIndex(url, response);
    return;
  }

  if (url.pathname === '/api/campaign-windows') {
    await getCampaignWindows(url, response);
    return;
  }

  if (url.pathname === '/api/hype-history') {
    await getHypeHistory(url, response);
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    response.writeHead(400).end('Bad request');
    return;
  }

  const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const filePath = path.resolve(publicRoot, relativePath);
  if (filePath !== publicRoot && !filePath.startsWith(`${publicRoot}${path.sep}`)) {
    response.writeHead(403).end('Forbidden');
    return;
  }

  try {
    const body = await readFile(filePath);
    response.writeHead(200, {
      'Content-Type': contentTypes[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    response.end(request.method === 'HEAD' ? undefined : body);
  } catch (error) {
    if (error.code === 'ENOENT' && !path.extname(pathname)) {
      try {
        const body = await readFile(path.join(publicRoot, 'index.html'));
        response.writeHead(200, { 'Content-Type': contentTypes['.html'] });
        response.end(request.method === 'HEAD' ? undefined : body);
        return;
      } catch (fallbackError) {
        console.error(JSON.stringify({ level: 'error', message: 'Static fallback failed', error: fallbackError.message }));
      }
    }
    const status = error.code === 'ENOENT' ? 404 : 500;
    response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(status === 404 ? 'Not found' : 'Internal server error');
    if (status === 500) console.error(JSON.stringify({ level: 'error', message: 'Static file read failed', error: error.message }));
  }
});

await loadEnvironment();
const port = Number(process.env.PORT) || 3000;
void connectMongo();

server.listen(port, '0.0.0.0', () => {
  console.log(JSON.stringify({ level: 'info', message: 'ArenaScope listening', port }));
});
