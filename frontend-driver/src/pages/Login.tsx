// Kept as a compatibility entry point for older imports. The live driver app
// uses DriverLogin, which authenticates against Supabase rather than the
// obsolete localhost SQLite API.
export { default } from "./DriverLogin";
