import mongoose from 'mongoose';

const oddsSnapshotSchema = new mongoose.Schema({
  source: { type: String, required: true, default: 'theoddsapi' },
  oddsEventId: { type: String, required: true },
  calendarEventSourceId: { type: String, default: null },
  eventName: { type: String, required: true },
  homeTeam: { type: String, required: true },
  awayTeam: { type: String, required: true },
  sport: { type: String, required: true },
  sportKey: { type: String, required: true },
  leagueId: { type: String, required: true },
  league: { type: String, required: true },
  countryCode: { type: String, required: true },
  region: { type: String, required: true },
  bookmakerKey: { type: String, required: true },
  bookmakerTitle: { type: String, required: true },
  marketKey: { type: String, required: true, default: 'h2h' },
  outcomeName: { type: String, required: true },
  eventStartAt: { type: Date, required: true },
  snapshotAt: { type: Date, required: true },
  marketUpdatedAt: { type: Date, default: null },
  price: { type: Number, required: true, min: 1 },
  previousPrice: { type: Number, default: null },
  priceDelta: { type: Number, default: null },
  changePercent: { type: Number, default: null },
  fetchedAt: { type: Date, required: true }
}, {
  collection: 'odds_snapshots',
  versionKey: false
});

oddsSnapshotSchema.index({ source: 1, oddsEventId: 1, bookmakerKey: 1, marketKey: 1, outcomeName: 1, snapshotAt: 1 }, { unique: true });
oddsSnapshotSchema.index({ calendarEventSourceId: 1, snapshotAt: -1 });
oddsSnapshotSchema.index({ countryCode: 1, snapshotAt: -1 });
oddsSnapshotSchema.index({ snapshotAt: 1 });

const OddsSnapshot = mongoose.models.OddsSnapshot
  ?? mongoose.model('OddsSnapshot', oddsSnapshotSchema);

export default OddsSnapshot;
