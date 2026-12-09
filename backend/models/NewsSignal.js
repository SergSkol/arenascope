import mongoose from 'mongoose';

const newsSignalSchema = new mongoose.Schema({
  source: { type: String, required: true, default: 'gdelt' },
  eventSourceId: { type: String, required: true },
  eventName: { type: String, required: true },
  sport: { type: String, required: true },
  league: { type: String, required: true },
  country: { type: String, default: null },
  countryCode: { type: String, required: true },
  sourceCountryCode: { type: String, required: true },
  homeTeam: { type: String, default: null },
  awayTeam: { type: String, default: null },
  eventStartAt: { type: Date, required: true },
  signalDate: { type: Date, required: true },
  windowStart: { type: Date, required: true },
  windowEnd: { type: Date, required: true },
  windowHours: { type: Number, default: 24 },
  articleCount: { type: Number, required: true, min: 0 },
  previousArticleCount: { type: Number, default: null },
  articleDelta: { type: Number, default: null },
  changePercent: { type: Number, default: null },
  baselineMean: { type: Number, default: null },
  baselineDays: { type: Number, default: 0 },
  volumeZScore: { type: Number, default: null },
  fetchedAt: { type: Date, required: true }
}, {
  collection: 'news_signals',
  versionKey: false
});

newsSignalSchema.index({ source: 1, eventSourceId: 1, signalDate: 1 }, { unique: true });
newsSignalSchema.index({ countryCode: 1, signalDate: -1 });
newsSignalSchema.index({ signalDate: -1 });
newsSignalSchema.index({ source: 1, signalDate: -1 });

const NewsSignal = mongoose.models.NewsSignal
  ?? mongoose.model('NewsSignal', newsSignalSchema);

export default NewsSignal;
