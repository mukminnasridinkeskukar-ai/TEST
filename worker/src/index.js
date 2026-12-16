/**
 * TEST - Entry Cloudflare Workers (produksi).
 * Deploy: lihat README.md. Kredensial Neon HANYA ada di secret Worker.
 */
import { makeNeonDb } from "./adapters/db.js";
import { handleApi } from "./router.js";
import * as store from "./store.js";

export default {
  async fetch(request, env) {
    // Adapter database tunggal: Neon PostgreSQL (dilarang dari frontend)
    env.db = makeNeonDb(env.NEON_DATABASE_URL);
    env.store = store;
    return handleApi(request, env);
  },
};
