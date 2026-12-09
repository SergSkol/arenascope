import mongoose from 'mongoose';

const dashboardSnapshotSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  data: { type: mongoose.Schema.Types.Mixed, required: true },
  updatedAt: { type: Date, default: Date.now }
}, {
  collection: 'dashboard_snapshots',
  versionKey: false
});

const DashboardSnapshot = mongoose.models.DashboardSnapshot
  ?? mongoose.model('DashboardSnapshot', dashboardSnapshotSchema);

export default DashboardSnapshot;
