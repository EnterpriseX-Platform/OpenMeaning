// Open a SQLite file for writing with whichever driver is available, so the example databases build on a fresh
// clone without a C++ toolchain: better-sqlite3 if it is installed, else node:sqlite (built into Node 22.13+).
// Both offer exec(sql), prepare(sql).run(...values) and close(). Only the example builders write; the tools never do.
export async function openWritableSqlite(file) {
  const want = (process.env.OPENMEANING_SQLITE_DRIVER ?? "").toLowerCase();
  if (want !== "node" && want !== "node:sqlite") {
    try {
      const Database = (await import("better-sqlite3")).default;
      return new Database(file);
    } catch (e) {
      if (want === "better-sqlite3") throw e;
    }
  }
  const emit = process.emitWarning;
  process.emitWarning = (w, ...rest) => (/SQLite is an experimental feature/i.test(String(w?.message ?? w)) ? undefined : emit.call(process, w, ...rest));
  try {
    const { createRequire } = await import("node:module");
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite");
    return new DatabaseSync(file);
  } catch {
    throw new Error("Building the example needs SQLite: use Node 22.13 or later (node:sqlite is built in), or npm install better-sqlite3.");
  } finally {
    process.emitWarning = emit;
  }
}
