// Imported first by test.mjs (imports run in order, before the test body). The offline tests must never reach
// a real project: no cloud database, no cloud storage, no Graphed token. Child processes inherit this env.
for (const k of Object.keys(process.env)) if (k === "DATABASE_URL" || k.startsWith("GRAPHED_") || k.startsWith("PG")) delete process.env[k];
process.env.PGLITE_DIR = "memory";
process.env.LOCAL_STORAGE_DIR = "./.data/test-storage";
