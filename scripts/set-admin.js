// Deprecated: the legacy 'admin' role is no longer trusted (it could be self-assigned).
// Leta staff access now comes from staff titles. Use:
//   node scripts/staff/bootstrap-founder.mjs --email you@leta.repair --name "Your Name"
// for the first founder, then invite everyone else from https://leta.repair/staff/ (Staff & titles).
console.error('scripts/set-admin.js is deprecated — use scripts/staff/bootstrap-founder.mjs (see docs/platform/staff-console.md).');
process.exit(1);
