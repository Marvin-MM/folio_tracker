import {
  createClient,
  LibsqlError,
  type Client,
  type InArgs,
  type InStatement,
  type Transaction,
  type TransactionMode,
} from "@libsql/client";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import { resolveMonorepoDatabaseUrl } from "./env";
import { withDbRetry } from "./retry";
import * as schema from "./schema";

export type AppDatabase = LibSQLDatabase<typeof schema>;
export type AppTransaction = Parameters<
  Parameters<AppDatabase["transaction"]>[0]
>[0];
export type DbExecutor = AppDatabase | AppTransaction;

export interface DbClientOptions {
  url?: string;
  authToken?: string;
  syncUrl?: string;
}

export interface DbConnection {
  client: Client;
  db: AppDatabase;
  enableForeignKeys: () => Promise<void>;
  pragmasReady: Promise<void>;
}

/**
 * All writers share one single-connection client. While an interactive writer
 * holds it, later writers wait until it commits, rolls back or closes.
 * Ordinary WAL reads use a separate handle and see the last committed state.
 */
function createLocalFileConnection(url: string): DbConnection {
  const config = { url, concurrency: 1, timeout: 0 };
  const reader = createClient(config);
  const writer = createClient(config);

  // Unknown SQL, including writable CTEs and PRAGMAs, stays on the writer.
  function isRead(sql: string) {
    return /^\s*(?:select\b|pragma\s+(?:foreign_keys|synchronous|journal_mode|database_list|temp_store|busy_timeout)\s*;?\s*$)/i.test(sql);
  }

  function configure(handle: Client) {
    const durability = process.env.FOLIO_SQLITE_SYNCHRONOUS?.trim().toUpperCase() || "NORMAL";
    if (durability !== "NORMAL" && durability !== "FULL") {
      throw new Error("FOLIO_SQLITE_SYNCHRONOUS must be NORMAL or FULL.");
    }
    return handle.executeMultiple(
      `PRAGMA foreign_keys = ON; PRAGMA synchronous = ${durability}; PRAGMA temp_store = MEMORY;`
    );
  }

  // A native lock error can leave a prepared statement on the libSQL handle.
  // Mark it immediately, then replace it once its current owner has finished.
  let reopenWriter = false;
  function noteLockError(error: unknown) {
    if (error instanceof LibsqlError && /^(SQLITE_BUSY|SQLITE_LOCKED)(_|$)/.test(error.code)) {
      reopenWriter = true;
    }
  }

  async function observeLocks<T>(operation: () => Promise<T>) {
    try {
      return await operation();
    } catch (error) {
      noteLockError(error);
      throw error;
    }
  }

  async function accessWriter<T>(operation: () => Promise<T>) {
    if (reopenWriter && !writer.closed) {
      await writer.reconnect();
      await configure(writer);
      reopenWriter = false;
    }
    return observeLocks(operation);
  }

  let writerTail = Promise.resolve();
  let generation = 0;
  function enqueueWriter<T>(operation: () => Promise<T>, heldUntil?: Promise<void>) {
    const requestedGeneration = generation;
    const result = writerTail.then(() => {
      if (requestedGeneration !== generation) throw new LibsqlError("The client was closed", "CLIENT_CLOSED");
      return operation();
    });
    // A successful BEGIN returns the transaction immediately to its caller,
    // while the next writer waits for the separate transaction-lifetime promise.
    writerTail = result.then(() => heldUntil, () => {});
    return result;
  }

  async function configureHandles() {
    await withDbRetry(() => accessWriter(() => writer.execute("PRAGMA journal_mode = WAL")));
    await configure(writer);
    await configure(reader);
  }

  let activeTransaction: Transaction | undefined;
  function holdTransaction(raw: Transaction, release: () => void): Transaction {
    function close() {
      try {
        raw.close();
      } catch (error) {
        noteLockError(error);
        throw error;
      } finally {
        if (activeTransaction === transaction) activeTransaction = undefined;
        release();
      }
    }

    async function statement<T>(operation: () => Promise<T>) {
      try {
        return await observeLocks(operation);
      } finally {
        // An explicit SQL ROLLBACK or an ON CONFLICT ROLLBACK can also end it.
        if (raw.closed) close();
      }
    }

    const transaction: Transaction = {
      execute(stmt: InStatement, args?: InArgs) {
        return statement(() => raw.execute(typeof stmt === "string" ? { sql: stmt, args } : stmt));
      },
      batch: (queries) => statement(() => raw.batch(queries)),
      executeMultiple: (sql) => statement(() => raw.executeMultiple(sql)),
      commit: () => observeLocks(() => raw.commit()).finally(close),
      rollback: () => observeLocks(() => raw.rollback()).finally(close),
      close,
      get closed() { return raw.closed; },
    };
    activeTransaction = transaction;
    return transaction;
  }

  let ready: Promise<void> | undefined;
  function trackInitialization(promise: Promise<void>) {
    ready = promise;
    // Reconnect is a void API in the SDK. Observe failures even when callers
    // omit await, and allow a later operation to retry a failed initialization.
    void promise.catch(() => {
      if (ready === promise) ready = undefined;
    });
    return promise;
  }
  const initialize = () => ready ?? trackInitialization(enqueueWriter(configureHandles));
  function writeWhenReady<T>(
    operation: () => Promise<T>,
    { retry = false, heldUntil }: { retry?: boolean; heldUntil?: Promise<void> } = {}
  ) {
    // Reserve a place synchronously. Even a same-tick close/reconnect must
    // invalidate work that was requested before the close.
    const initialized = initialize();
    return enqueueWriter(async () => {
      await initialized;
      const run = () => accessWriter(operation);
      return retry ? withDbRetry(run) : run();
    }, heldUntil);
  }

  function readWhenReady<T>(operation: () => Promise<T>) {
    const requestedGeneration = generation;
    return initialize().then(() => withDbRetry(() => {
      if (requestedGeneration !== generation) throw new LibsqlError("The client was closed", "CLIENT_CLOSED");
      return operation();
    }));
  }

  const client: Client = {
    execute(stmt: InStatement, args?: InArgs) {
      const input = typeof stmt === "string" ? { sql: stmt, args: args ?? [] } : stmt;
      return isRead(input.sql)
        ? readWhenReady(() => reader.execute(input))
        : writeWhenReady(() => writer.execute(input), { retry: true });
    },
    batch(queries, mode) {
      const readsOnly = mode !== "write" && queries.every((query) => {
        const statement = Array.isArray(query) ? query[0] : query;
        return isRead(typeof statement === "string" ? statement : statement.sql);
      });
      return readsOnly
        ? readWhenReady(() => reader.batch(queries, mode))
        : writeWhenReady(() => writer.batch(queries, mode), { retry: true });
    },
    migrate: (queries) => writeWhenReady(() => writer.migrate(queries)),
    executeMultiple: (sql) => writeWhenReady(() => writer.executeMultiple(sql)),
    sync: () => writeWhenReady(() => writer.sync()),
    transaction(mode?: TransactionMode) {
      const lifetime = Promise.withResolvers<void>();
      return writeWhenReady(async () => {
        const raw = await writer.transaction(mode);
        if (raw.closed) throw new LibsqlError("The transaction was closed", "TRANSACTION_CLOSED");
        return holdTransaction(raw, lifetime.resolve);
      }, { retry: true, heldUntil: lifetime.promise });
    },
    protocol: reader.protocol,
    get closed() {
      return writer.closed;
    },
    close() {
      generation++;
      try {
        activeTransaction?.close();
      } finally {
        writer.close();
        reader.close();
      }
    },
    reconnect() {
      return trackInitialization(enqueueWriter(async () => {
        await Promise.all([reader.reconnect(), writer.reconnect()]);
        reopenWriter = false;
        await configureHandles();
      }));
    },
  };
  return {
    client,
    db: drizzle(client, { schema }),
    enableForeignKeys: initialize,
    get pragmasReady() { return initialize(); },
  };
}

export function createDbConnection(options: DbClientOptions = {}): DbConnection {
  const environment = options.url === undefined ? process.env : undefined;
  const isTestEnv =
    environment?.VITEST === "true" || environment?.NODE_ENV === "test";
  const rawUrl =
    options.url ??
    environment?.TURSO_DATABASE_URL ??
    (isTestEnv ? "file::memory:" : "file:local.db");
  const url =
    options.url !== undefined ? rawUrl : resolveMonorepoDatabaseUrl(rawUrl);
  const authToken = options.authToken ?? (environment?.TURSO_AUTH_TOKEN || undefined);
  const syncUrl = options.syncUrl ?? environment?.TURSO_SYNC_URL?.trim();
  // A replica may lag a revocation. All app reads and writes use the authority.
  const databaseUrl = url.startsWith("file:") && syncUrl ? syncUrl : url;
  const isLocalFile = databaseUrl.startsWith("file:");
  const persistentFile =
    isLocalFile &&
    !databaseUrl.includes(":memory:") &&
    !/[?&]mode=memory(?:&|$)/.test(databaseUrl);
  if (persistentFile) return createLocalFileConnection(databaseUrl);

  const client = createClient({ url: databaseUrl, authToken });
  const enableForeignKeys = async () => {
    await client.execute("PRAGMA foreign_keys = ON");
  };
  // The in-memory driver enables foreign keys on its only handle by default.
  return { client, db: drizzle(client, { schema }), enableForeignKeys, pragmasReady: Promise.resolve() };
}

const globalForDb = globalThis as unknown as {
  __folioDbConnection?: DbConnection;
};

function getSingletonConnection(): DbConnection {
  if (!globalForDb.__folioDbConnection) {
    globalForDb.__folioDbConnection = createDbConnection();
  }
  return globalForDb.__folioDbConnection;
}

export const dbConnection = getSingletonConnection();
export const libsqlClient = dbConnection.client;
export const db: AppDatabase = dbConnection.db;
