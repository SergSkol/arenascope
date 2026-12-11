import mongoose from 'mongoose';

const calendarEventSchema = new mongoose.Schema({
  source: { type: String, required: true, default: 'thesportsdb' },
  sourceEventId: { type: String, required: true },
  eventName: { type: String, required: true },
  sport: { type: String, required: true },
  league: { type: String, required: true },
  leagueId: { type: String, required: true },
  leagueBadge: { type: String, default: null },
  country: { type: String, default: null },
  countryCode: { type: String, default: null },
  homeTeam: { type: String, default: null },
  awayTeam: { type: String, default: null },
  venue: { type: String, default: null },
  startAt: { type: Date, required: true },
  localDate: { type: String, default: null },
  status: { type: String, default: 'scheduled' },
  sourceUpdatedAt: { type: Date, default: null },
  fetchedAt: { type: Date, default: Date.now }
}, {
  collection: 'calendar_events',
  versionKey: false
});

calendarEventSchema.index({ source: 1, sourceEventId: 1 }, { unique: true });
calendarEventSchema.index({ startAt: 1, sport: 1, countryCode: 1 });

const CalendarEvent = mongoose.models.CalendarEvent
  ?? mongoose.model('CalendarEvent', calendarEventSchema);

export default CalendarEvent;
