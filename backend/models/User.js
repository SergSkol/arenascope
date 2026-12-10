import mongoose from 'mongoose';

const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  email: { type: String, required: true, lowercase: true, trim: true, unique: true, maxlength: 254 },
  passwordSalt: { type: String, required: true },
  passwordHash: { type: String, required: true },
  verifiedAt: { type: Date, default: null },
  verificationTokenHash: { type: String, default: null },
  verificationExpiresAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
}, {
  collection: 'users',
  versionKey: false
});

userSchema.pre('save', function updateTimestamp() {
  this.updatedAt = new Date();
});

const User = mongoose.models.User ?? mongoose.model('User', userSchema);

export default User;
