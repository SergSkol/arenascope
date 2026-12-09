import mongoose from 'mongoose';

const publicHolidaySchema = new mongoose.Schema({
  countryCode: { type: String, required: true },
  date: { type: Date, required: true },
  name: { type: String, required: true },
  localName: { type: String, default: null },
  global: { type: Boolean, default: false },
  counties: { type: [String], default: [] },
  types: { type: [String], default: [] },
  fetchedAt: { type: Date, default: Date.now }
}, {
  collection: 'public_holidays',
  versionKey: false
});

publicHolidaySchema.index({ countryCode: 1, date: 1, name: 1 }, { unique: true });

const PublicHoliday = mongoose.models.PublicHoliday
  ?? mongoose.model('PublicHoliday', publicHolidaySchema);

export default PublicHoliday;
