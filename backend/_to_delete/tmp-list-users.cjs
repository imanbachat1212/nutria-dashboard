require("dotenv").config();
const mongoose = require("mongoose");
(async () => {
  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 15000 });
  const db = mongoose.connection.db;
  const roles = Object.fromEntries((await db.collection("roles").find({}).toArray()).map(r => [String(r._id), r.name || r.key || r.label]));
  const users = await db.collection("users").find({}, { projection: { password: 0 } }).toArray();
  for (const u of users) {
    console.log([u.email, u.name, roles[String(u.role)] || String(u.role), u.active === false ? "INACTIVE" : "active", u.removedAt ? "REMOVED" : "", u.lastLoginAt ? new Date(u.lastLoginAt).toISOString().slice(0,10) : "never"].join(" | "));
  }
  await mongoose.disconnect();
})().catch(e => { console.error("ERR", e.message); process.exit(1); });
