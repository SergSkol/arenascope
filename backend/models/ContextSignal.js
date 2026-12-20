import mongoose from 'mongoose';

const contextSignalSchema = new mongoose.Schema({
  eventSourceId: { type: String, required: true },
  eventName: { type: String, default: null },
  sport: { type: String, default: null },
  leagueId: { type: String, default: null },
  countryCode: { type: String, default: null },
  eventStartAt: { type: Date, default: null },
  source: { type: String, required: true },
  signalType: { type: String, required: true },
  sourceId: { type: String, required: true },
  signalAt: { type: Date, required: true },
  value: { type: Number, default: null },
  metadata: { type: mongoose.Schema.Types.Mixed, default: {} }
}, { collection: 'context_signals', versionKey: false });

contextSignalSchema.index({ eventStartAt: 1, countryCode: 1, sport: 1 });
const ContextSignal = mongoose.models.ContextSignal ?? mongoose.model('ContextSignal', contextSignalSchema);
export default ContextSignal;
