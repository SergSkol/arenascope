import mongoose from 'mongoose';

const audienceInterestSchema = new mongoose.Schema({
  source: { type: String, required: true, default: 'wikipedia' },
  eventSourceId: { type: String, required: true },
  eventName: { type: String, required: true },
  sport: { type: String, required: true },
  league: { type: String, required: true },
  countryCode: { type: String, required: true },
  language: { type: String, required: true },
  homeTeam: { type: String, required: true },
  awayTeam: { type: String, required: true },
  homePageTitle: { type: String, required: true },
  awayPageTitle: { type: String, required: true },
  eventStartAt: { type: Date, required: true },
  signalDate: { type: Date, required: true },
  windowStart: { type: Date, required: true },
  windowEnd: { type: Date, required: true },
  pageviews: { type: Number, required: true, min: 0 },
  previousPageviews: { type: Number, default: null },
  pageviewDelta: { type: Number, default: null },
  changePercent: { type: Number, default: null },
  baselineMean: { type: Number, default: null },
  baselineDays: { type: Number, default: 0 },
  volumeZScore: { type: Number, default: null },
  fetchedAt: { type: Date, required: true }
}, {
  collection: 'audience_interest',
  versionKey: false
});

audienceInterestSchema.index({ source: 1, eventSourceId: 1, signalDate: 1 }, { unique: true });
audienceInterestSchema.index({ countryCode: 1, signalDate: -1 });
audienceInterestSchema.index({ source: 1, signalDate: -1 });

const AudienceInterest = mongoose.models.AudienceInterest
  ?? mongoose.model('AudienceInterest', audienceInterestSchema);

export default AudienceInterest;
