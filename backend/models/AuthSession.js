import mongoose from 'mongoose';

const authSessionSchema = new mongoose.Schema({
  sessionTokenHash: { type: String, required: true, unique: true },
  userId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'User' },
  expiresAt: { type: Date, required: true },
  createdAt: { type: Date, default: Date.now }
}, {
  collection: 'auth_sessions',
  versionKey: false
});

authSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
authSessionSchema.index({ userId: 1 });

const AuthSession = mongoose.models.AuthSession
  ?? mongoose.model('AuthSession', authSessionSchema);

export default AuthSession;
