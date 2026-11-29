/**
 * النسخ الاحتياطي الظاهر — «الطريقة أ» من خطة العمل بدون إنترنت.
 *
 * القاعدة الحيّة تبقى في ذاكرة التطبيق (الأسرع والأأمن)، وهذه الوحدة تضيف:
 *  1. **لقطة JSON شاملة** لكل الجداول (مقروءة، قابلة للنقل بين الأجهزة).
 *  2. **نسخة ملف قاعدة بيانات حقيقية** (`.db`) عبر `VACUUM INTO` (أندرويد).
 *  3. حفظها في مجلد ظاهر: `Documents/Mrkzenma/` على ذاكرة الهاتف، مع خيار
 *     «حفظ في مكان آخر» عبر مشاركة النظام (يصل إلى بطاقة الميموري أو Drive).
 *  4. الاستعادة من أي ملف يلتقطه المستخدم (JSON أو `.db`) من أي مجلد.
 *
 * ملاحظات المنصة:
 *  - أندرويد 11+: التطبيق يكتب/يقرأ ملفاته التي أنشأها في `Documents` بلا إذن
 *    خاص، ونطلب الإذن فقط للأجهزة الأقدم (حتى API 28).
 *  - المتصفح: لا يوجد نظام ملفات → ننزّل الملف كتنزيل عادي، والاستعادة عبر
 *    مُنتقي الملفات نفسه.
 */

import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import {
  getDB,
  persistNow,
  isNativePlatform,
  exportDatabaseFile,
  importDatabaseFile,
  queryRaw,
  runRawSql,
} from "./sqliteClient";
import {
  getTableRows,
  replaceTableRows,
  getLocalRowCounts,
  getTablePk,
  getTableColumns,
  isKnownTable,
  SNAPSHOT_TABLES,
  SNAPSHOT_INTERNAL_TABLES,
  getCachedSetting,
  setCachedSetting,
} from "./localDB";
import { getDeviceId, getLocalOwnerId, linkDeviceToAccount } from "./localAuth";
import { supabase } from "@/integrations/supabase/client";
import { recordBackupTime } from "./syncStatus";
import {
  buildSnapshot,
  dbFileName,
  groupRowCounts,
  mergeTableRows,
  parseSnapshot,
  rowKey,
  snapshotFileName,
  RESTORE_PENDING_MIGRATION_SETTING,
  type DbSnapshot,
  type MergeOutcome,
  type MergeStrategy,
  type ParseResult,
  type SnapshotRow,
} from "@/lib/db-snapshot";

/** اسم المجلد الظاهر الذي تُحفظ فيه النسخ. */
export const BACKUP_FOLDER = "Mrkzenma";
/** مجلد النسخ قبل إعادة التسمية — يُقرأ منه فقط حتى لا تختفي النسخ القديمة. */
export const LEGACY_BACKUP_FOLDER = "Msabka";

const ALL_SNAPSHOT_TABLES = [...SNAPSHOT_TABLES, ...SNAPSHOT_INTERNAL_TABLES];

export type SaveResult = {
  fileName: string;
  /** المسار داخل التخزين (نسبي للمجلد المختار). */
  path: string;
  /** وصف عربي لمكان الحفظ يُعرض للمستخدم. */
  locationLabel: string;
  /** رابط يمكن مشاركته/فتحه (file:// على الجهاز). */
  uri: string | null;
  bytes: number;
};

export type BackupFileInfo = {
  name: string;
  size: number;
  modifiedAt: number | null;
  kind: "json" | "db" | "other";
};

/** نتيجة استعادة جدول واحد. */
export type RestoredTable = {
  table: string;
  /** عدد الصفوف التي صارت في الجدول بعد الاستعادة. */
  written: number;
  inserted: number;
  updated: number;
  keptLocal: number;
  conflicts: number;
};

export type RestoreReport = {
  strategy: MergeStrategy;
  tables: RestoredTable[];
  totals: { inserted: number; updated: number; keptLocal: number; conflicts: number };
};

const assertBrowser = () => {
  if (typeof window === "undefined") {
    throw new Error("النسخ الاحتياطي متاح داخل التطبيق/المتصفح فقط (client-side).");
  }
};

// ============================================================
// بناء اللقطة وقراءتها
// ============================================================

/**
 * الحد الأقصى لحجم بايتات `media_files` المضمّنة في لقطة JSON النصية (~3MB من الملفات).
 * عند وجود عشرات الصور والفيديوهات (عشرات أو مئات الميجابايت)، تحميلها كلها دفعة واحدة
 * عبر جسر SQLite وتحويلها بـ JSON.stringify يُسقط تطبيق أندرويد بنفاد الذاكرة (OOM / CursorWindow).
 * النسخة الكاملة للملفات الضخمة تتم عبر «نسخ ملف القاعدة (.db)» أو التخزين السحابي.
 */
const MAX_JSON_MEDIA_BASE64_CHARS = 4_000_000;
const SAFE_SQL_SUBSTR_CHARS = 1_048_576;

const readMediaFilesForJsonSnapshot = async (): Promise<SnapshotRow[]> => {
  try {
    const [summary] = await queryRaw(
      "SELECT COALESCE(SUM(LENGTH(data)), 0) AS total_chars FROM media_files",
    );
    const totalChars = Number(summary?.total_chars ?? 0);
    if (totalChars <= 0 || totalChars > MAX_JSON_MEDIA_BASE64_CHARS) {
      return [];
    }

    const metas = await queryRaw(
      "SELECT id, mime_type, LENGTH(data) AS total_len FROM media_files",
    );
    const out: SnapshotRow[] = [];
    for (const meta of metas) {
      const id = String(meta.id ?? "");
      const mimeType = String(meta.mime_type ?? "");
      const totalLen = Number(meta.total_len ?? 0);
      let data = "";
      for (let offset = 1; offset <= totalLen; offset += SAFE_SQL_SUBSTR_CHARS) {
        const [chunkRow] = await queryRaw(
          "SELECT SUBSTR(data, ?, ?) AS chunk FROM media_files WHERE id = ?",
          [offset, SAFE_SQL_SUBSTR_CHARS, id],
        );
        if (!chunkRow || chunkRow.chunk == null) break;
        data += String(chunkRow.chunk);
      }
      out.push({ id, mime_type: mimeType, data });
    }
    return out;
  } catch (err) {
    console.warn("تخطي تضمين بايتات الوسائط في لقطة JSON لتجنب استنزاف الذاكرة:", err);
    return [];
  }
};

/** يبني لقطة JSON شاملة من القاعدة المحلية الحالية. */
export const createSnapshot = async (): Promise<DbSnapshot> => {
  assertBrowser();
  await persistNow();
  const tables: Record<string, SnapshotRow[]> = {};
  for (const table of ALL_SNAPSHOT_TABLES) {
    if (table === "media_files") {
      tables[table] = await readMediaFilesForJsonSnapshot();
      continue;
    }
    tables[table] = (await getTableRows<SnapshotRow>(table)) as SnapshotRow[];
  }
  const [deviceId, ownerId] = await Promise.all([getDeviceId(), getLocalOwnerId()]);
  return buildSnapshot(tables, { deviceId, ownerId });
};

/** يقرأ نص ملف نسخة ويتحقق من صلاحيته. */
export const readSnapshotText = (text: string): ParseResult => parseSnapshot(text);

// جلسة الجهاز والهوية والـ PIN ليست بيانات عمل قابلة للاستبدال من ملف قديم.
// استعادتها كانت تُرجع `local-device` فوق جلسة الحساب المفتوح، ثم تفسّر طبقة
// عزل الحسابات الصفوف المستعادة كبيانات حساب آخر فتمسحها عند أول قراءة.
const LOCAL_AUTH_SETTING_KEYS = [
  "local_auth:identity",
  "local_auth:pin",
  "local_auth:pin_lock",
  "local_auth:session",
  "local_auth:device_id",
] as const;

const preserveCurrentAuthSettings = async () => {
  const values = new Map<string, unknown>();
  for (const key of LOCAL_AUTH_SETTING_KEYS) {
    values.set(key, await getCachedSetting<unknown>(key));
  }
  return values;
};

/**
 * الهوية التي تنتمي إليها بيانات الجهاز الآن: الجلسة السحابية المفتوحة،
 * أو الجلسة المحلية (بهاوية محفوظة / وضع الجهاز) عند غيابها.
 * تُحسب **قبل** دمج جداول `settings` (الذي يستبدل مفاتيح الجلسة لحظياً
 * بقيم الملف القديم) حتى لا تُقرأ جلسة منتهية من داخل النسخة.
 */
const resolveActiveOwnerId = async (): Promise<string | null> => {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  return session?.user?.id ?? (await getLocalOwnerId());
};

/**
 * تُنسب الصفوف التي جاءت فعلاً من ملف النسخة إلى الجلسة المفتوحة الآن.
 *
 * كل شاشات القراءة تُصفّي بالـ `user_id` الخاص بالجلسة الحالية، فصفوف ملف
 * يملكها حساب آخر (أو «وضع الجهاز») تُكتب في SQLite ثم **تختفي من كل
 * الشاشات** — وهذا خلل «البيانات لا تظهر بعد الاستعادة». الصفوف المحلية
 * التي لم يأتِ منها الملف تبقى بملكها الأصلي فلا تُسرق حساباً آخر.
 */
const adoptRestoredRows = <T extends SnapshotRow>(
  tableName: string,
  finalRows: T[],
  incomingKeys: ReadonlySet<string>,
  pk: string[],
  activeOwnerId: string | null,
): T[] => {
  if (!activeOwnerId || incomingKeys.size === 0) return finalRows;
  const columns = getTableColumns(tableName);
  if (!columns.includes("user_id")) return finalRows;

  const hasAudit = columns.includes("local_updated_at");
  const stamp = new Date().toISOString();
  let changed = false;
  const adopted = finalRows.map((row) => {
    if (!incomingKeys.has(rowKey(row, pk))) return row;
    if (row.user_id === activeOwnerId) return row;
    changed = true;
    // تُرقى ختمة التعديل المحلي كي تفوز النسخة المستعادة في دمج «الأحدث
    // يفوز» مع السحابة — نفس سلوك إعادة النسب عند ربط بيانات الجهاز.
    return {
      ...row,
      user_id: activeOwnerId,
      ...(hasAudit ? { local_updated_at: stamp } : {}),
    } as T;
  });
  return changed ? adopted : finalRows;
};

/**
 * إنهاء الاستعادة في سياق الحساب المفتوح الآن، لا في سياق الجلسة القديمة
 * المحفوظة داخل الملف. وتبقى النسخة محمية من التنزيل التلقائي حتى ترحيلها.
 */
const finalizeRestoredSnapshot = async (
  authSettings: Map<string, unknown>,
  activeOwnerId: string | null,
) => {
  for (const [key, value] of authSettings) {
    await setCachedSetting(key, value ?? null);
  }

  if (activeOwnerId) {
    // بيانات «وضع الجهاز» المحلية (غير القادمة من الملف) تنسب للحساب المفتوح
    // كي لا يمسحها فحص عزل الحسابات، سواء كانت الاستعادة online أو offline.
    await linkDeviceToAccount(activeOwnerId);
    await setCachedSetting("cache_user_id", activeOwnerId);
  }

  await setCachedSetting(RESTORE_PENDING_MIGRATION_SETTING, true);
  await persistNow();
};

/**
 * استعادة لقطة إلى القاعدة المحلية.
 * مع `replace` تُمسح الجداول المشمولة أولاً؛ ومع سياسات الدمج يُقارن صف بصف.
 */
export const restoreSnapshot = async (
  snapshot: DbSnapshot,
  strategy: MergeStrategy = "merge-newest",
  /** استعادة جزئية: لا تُستعاد إلا هذه الجداول. غيابها = استعادة كل شيء. */
  onlyTables?: string[],
): Promise<RestoreReport> => {
  assertBrowser();
  await persistNow();
  const authSettings = await preserveCurrentAuthSettings();
  const activeOwnerId = await resolveActiveOwnerId();

  const tables: RestoredTable[] = [];
  const totals = { inserted: 0, updated: 0, keptLocal: 0, conflicts: 0 };

  for (const [tableName, incoming] of Object.entries(snapshot.tables)) {
    if (!isKnownTable(tableName)) continue;
    if (!ALL_SNAPSHOT_TABLES.includes(tableName)) continue;
    if (onlyTables && !onlyTables.includes(tableName)) continue;

    // جدول الملفات الثنائية لا يُقرأ بـ SELECT * أبداً لتفادي نفاد ذاكرة أندرويد.
    if (tableName === "media_files") {
      const incomingFiles = (incoming ?? []) as SnapshotRow[];
      if (incomingFiles.length === 0) continue;
      if (strategy === "replace") {
        await runRawSql("DELETE FROM media_files");
      }
      let written = 0;
      for (const fileRow of incomingFiles) {
        if (!fileRow?.id || typeof fileRow.data !== "string") continue;
        await runRawSql(
          "INSERT OR REPLACE INTO media_files (id, mime_type, data) VALUES (?, ?, ?)",
          [
            String(fileRow.id),
            String(fileRow.mime_type ?? "application/octet-stream"),
            fileRow.data,
          ],
        );
        written++;
      }
      totals.inserted += written;
      tables.push({
        table: tableName,
        written,
        inserted: written,
        updated: 0,
        keptLocal: 0,
        conflicts: 0,
      });
      continue;
    }

    const pk = getTablePk(tableName);
    const local = strategy === "replace" ? [] : await getTableRows<SnapshotRow>(tableName);
    const outcome = mergeTableRows(local, (incoming ?? []) as SnapshotRow[], pk, strategy);

    const rowsToWrite = adoptRestoredRows(
      tableName,
      outcome.rows,
      new Set(outcome.incomingKeys),
      pk,
      activeOwnerId,
    );
    await replaceTableRows(tableName, rowsToWrite);
    totals.inserted += outcome.inserted;
    totals.updated += outcome.updated;
    totals.keptLocal += outcome.keptLocal;
    totals.conflicts += outcome.conflicts;
    tables.push({
      table: tableName,
      written: rowsToWrite.length,
      inserted: outcome.inserted,
      updated: outcome.updated,
      keptLocal: outcome.keptLocal,
      conflicts: outcome.conflicts,
    });
  }

  await finalizeRestoredSnapshot(authSettings, activeOwnerId);
  return { strategy, tables, totals };
};

// ============================================================
// كتابة الملفات على الجهاز
// ============================================================

const directoryCandidates: { directory: Directory; label: string }[] = [
  { directory: Directory.Documents, label: `مجلد المستندات (Documents/${BACKUP_FOLDER})` },
  { directory: Directory.External, label: `ذاكرة التطبيق الخارجية (${BACKUP_FOLDER})` },
  { directory: Directory.Data, label: `ذاكرة التطبيق الداخلية (${BACKUP_FOLDER})` },
];

/** يطلب إذن التخزين للأجهزة القديمة (لا يؤثر على أندرويد 11+). */
const ensureStoragePermission = async (): Promise<void> => {
  try {
    const status = await Filesystem.checkPermissions();
    if (status.publicStorage === "granted" || status.publicStorage === "prompt") {
      if (status.publicStorage !== "granted") await Filesystem.requestPermissions();
    }
  } catch {
    // بعض المنصات لا تدعم الاستعلام — نكمل ونعتمد على الارتداد بين المجلدات.
  }
};

const ensureFolder = async (directory: Directory): Promise<void> => {
  try {
    await Filesystem.mkdir({ path: BACKUP_FOLDER, directory, recursive: true });
  } catch {
    // المجلد موجود غالباً — الخطأ هنا غير قاتل.
  }
};

const toBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
};

/** تنزيل ملف في المتصفح (لا يوجد نظام ملفات متاح في الويب). */
const downloadInBrowser = (fileName: string, data: string | Blob): SaveResult => {
  const blob = typeof data === "string" ? new Blob([data], { type: "application/json" }) : data;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return {
    fileName,
    path: fileName,
    locationLabel: "تنزيلات المتصفح",
    uri: url,
    bytes: blob.size,
  };
};

/** يكتب نصاً في أول مجلد يسمح به الجهاز، ويرجع مكان الحفظ الفعلي. */
const writeTextToVisibleFolder = async (fileName: string, content: string): Promise<SaveResult> => {
  if (!(await isNativePlatform())) return downloadInBrowser(fileName, content);

  await ensureStoragePermission();
  let lastError: unknown = null;

  for (const candidate of directoryCandidates) {
    try {
      await ensureFolder(candidate.directory);
      const path = `${BACKUP_FOLDER}/${fileName}`;
      await Filesystem.writeFile({
        path,
        data: content,
        directory: candidate.directory,
        encoding: Encoding.UTF8,
        recursive: true,
      });
      const uri = await Filesystem.getUri({ path, directory: candidate.directory }).catch(
        () => null,
      );
      return {
        fileName,
        path,
        locationLabel: candidate.label,
        uri: uri?.uri ?? null,
        bytes: new Blob([content]).size,
      };
    } catch (err) {
      lastError = err;
    }
  }

  throw new Error(
    `تعذّر حفظ النسخة في أي مجلد متاح: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
};

// ============================================================
// واجهات الحفظ والاستعادة
// ============================================================

/** يحفظ لقطة JSON في مجلد ظاهر. */
export const saveSnapshotToFile = async (snapshot?: DbSnapshot): Promise<SaveResult> => {
  const data = snapshot ?? (await createSnapshot());
  const ownerId = data.owner_id ?? (await getLocalOwnerId());
  const fileName = snapshotFileName(new Date(), ownerId);
  const result = await writeTextToVisibleFolder(fileName, JSON.stringify(data));
  await recordBackupTime().catch(() => undefined);
  return result;
};

/**
 * نسخة `.db` طبق الأصل من ملف القاعدة (أندرويد/iOS).
 * تُنفَّذ عبر `VACUUM INTO` فتُنتج قاعدة سليمة ومضغوطة بلا معاملات عالقة.
 */
export const saveDatabaseFileCopy = async (): Promise<SaveResult> => {
  assertBrowser();
  if (!(await isNativePlatform())) {
    throw new Error("نسخ ملف القاعدة (.db) متاح في تطبيق أندرويد — في المتصفح استخدم لقطة JSON.");
  }
  await persistNow();
  await ensureStoragePermission();

  const fileName = dbFileName(new Date());
  let lastError: unknown = null;

  // نجرب كل مجلد بالترتيب حول VACUUM INTO نفسه (لأن أندرويد 11+ قد يمنع محرك C SQLite
  // من الكتابة المباشرة في Documents بينما يسمح فوراً بـ External أو Data).
  for (const candidate of directoryCandidates) {
    try {
      await ensureFolder(candidate.directory);
      const relativePath = `${BACKUP_FOLDER}/${fileName}`;
      await Filesystem.deleteFile({ path: relativePath, directory: candidate.directory }).catch(
        () => undefined,
      );
      const uriResult = await Filesystem.getUri({
        path: relativePath,
        directory: candidate.directory,
      });
      const absolutePath = decodeURIComponent(uriResult.uri.replace(/^file:\/\//, ""));
      await exportDatabaseFile(absolutePath);
      const bytes = await fileSize(relativePath, candidate.directory).catch(() => 0);
      await recordBackupTime().catch(() => undefined);

      return {
        fileName,
        path: relativePath,
        locationLabel: candidate.label,
        uri: uriResult.uri,
        bytes,
      };
    } catch (err) {
      lastError = err;
    }
  }

  throw new Error(
    `تعذّر نسخ ملف القاعدة (.db): ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
};

const fileSize = async (path: string, directory: Directory): Promise<number> => {
  const stat = await Filesystem.stat({ path, directory });
  return Number(stat.size ?? 0);
};

/** قائمة النسخ المحفوظة في مجلد النسخ (إن وُجد). */
export const listBackupFiles = async (): Promise<BackupFileInfo[]> => {
  assertBrowser();
  if (!(await isNativePlatform())) return [];
  const out: BackupFileInfo[] = [];

  for (const candidate of directoryCandidates) {
    // نقرأ المجلد الجديد ثم مجلد ما قبل إعادة التسمية، حتى تظهر النسخ القديمة
    // أيضاً ويستطيع المستخدم استعادتها من داخل التطبيق.
    for (const folder of [BACKUP_FOLDER, LEGACY_BACKUP_FOLDER]) {
      try {
        const result = await Filesystem.readdir({ path: folder, directory: candidate.directory });
        for (const entry of result.files) {
          const name = typeof entry === "string" ? entry : entry.name;
          const size = typeof entry === "string" ? 0 : Number(entry.size ?? 0);
          const mtime =
            typeof entry === "string" || !entry.mtime ? null : new Date(entry.mtime).getTime();
          if (out.some((existing) => existing.name === name)) continue; // مجلد مكرر
          out.push({
            name,
            size,
            modifiedAt: mtime,
            kind: name.endsWith(".json") ? "json" : name.endsWith(".db") ? "db" : "other",
          });
        }
      } catch {
        // المجلد غير موجود في هذه الوجهة — نجرب التالية.
      }
    }
    if (out.length > 0) break; // أول وجهة تحتوي ملفات تكفي
  }

  return out.sort((a, b) => (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0));
};

export type PickedFile =
  { name: string; kind: "json"; text: string } | { name: string; kind: "db"; bytes: Uint8Array };

/**
 * يلتقط ملف نسخة من أي مجلد (بما فيه بطاقة الميموري) عبر مُنتقي الملفات.
 * يعمل في المتصفح وفي WebView أندرويد بنفس الآلية المستعملة لاستيراد Excel.
 */
export const pickBackupFile = (): Promise<PickedFile | null> => {
  assertBrowser();
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,.db,application/json,application/octet-stream";
    input.style.display = "none";
    document.body.appendChild(input);

    const cleanup = () => input.remove();
    input.oncancel = () => {
      cleanup();
      resolve(null);
    };
    input.onchange = async () => {
      const file = input.files?.[0];
      cleanup();
      if (!file) return resolve(null);
      try {
        const buffer = new Uint8Array(await file.arrayBuffer());
        if (file.name.toLowerCase().endsWith(".db")) {
          resolve({ name: file.name, kind: "db", bytes: buffer });
        } else {
          resolve({ name: file.name, kind: "json", text: new TextDecoder("utf-8").decode(buffer) });
        }
      } catch (err) {
        console.error("تعذّرت قراءة الملف:", err);
        resolve(null);
      }
    };
    input.click();
  });
};

/**
 * يستعيد من ملف التقطه المستخدم: JSON عبر الدمج، أو `.db` عبر ربطه كقاعدة
 * قراءة ونسخ جداوله (أندرويد فقط).
 */
export const restoreFromPickedFile = async (
  file: PickedFile,
  strategy: MergeStrategy = "merge-newest",
  /** استعادة جزئية: قائمة الجداول المطلوبة فقط (أو كل شيء إن غابت). */
  onlyTables?: string[],
): Promise<RestoreReport> => {
  if (onlyTables && onlyTables.length === 0) {
    throw new Error("لم تختر أي جزء للاستعادة.");
  }
  if (file.kind === "json") {
    const parsed = parseSnapshot(file.text);
    if (!parsed.ok) throw new Error(parsed.error);
    return restoreSnapshot(parsed.snapshot, strategy, onlyTables);
  }

  if (!(await isNativePlatform())) {
    throw new Error("استعادة ملف قاعدة بيانات (.db) مدعومة في تطبيق أندرويد فقط.");
  }
  const authSettings = await preserveCurrentAuthSettings();
  const activeOwnerId = await resolveActiveOwnerId();

  // ننسخ الملف الملتقط إلى ذاكرة التطبيق ثم نربطه — ATTACH يحتاج مساراً حقيقياً.
  const stagingPath = `${BACKUP_FOLDER}/restore-${Date.now()}.db`;
  await ensureFolder(Directory.Data);
  await Filesystem.writeFile({
    path: stagingPath,
    data: toBase64(file.bytes),
    directory: Directory.Data,
    recursive: true,
  });
  const uri = await Filesystem.getUri({ path: stagingPath, directory: Directory.Data });
  const absolute = uri.uri.replace(/^file:\/\//, "");

  try {
    await persistNow();
    await importDatabaseFile(
      absolute,
      onlyTables ?? ALL_SNAPSHOT_TABLES,
      strategy === "replace" ? "replace" : "merge",
      activeOwnerId,
    );
    await finalizeRestoredSnapshot(authSettings, activeOwnerId);
    // بعد الاستعادة الثنائية نطبّق سياسة الدمج على اللقطة الناتجة إن لزم.
    const counts = await getLocalRowCounts(
      onlyTables ? SNAPSHOT_TABLES.filter((t) => onlyTables.includes(t)) : SNAPSHOT_TABLES,
    );
    return {
      strategy,
      tables: Object.entries(counts).map(([table, rows]) => ({
        table,
        written: rows,
        inserted: rows,
        updated: 0,
        keptLocal: 0,
        conflicts: 0,
      })),
      totals: {
        inserted: Object.values(counts).reduce((sum, n) => sum + n, 0),
        updated: 0,
        keptLocal: 0,
        conflicts: 0,
      },
    };
  } finally {
    await Filesystem.deleteFile({ path: stagingPath, directory: Directory.Data }).catch(
      () => undefined,
    );
  }
};

/** يشارك ملف نسخة عبر نظام أندرويد (حفظ في Files/الميموري/Drive/واتساب…). */
export const shareSavedFile = async (result: SaveResult, title: string): Promise<boolean> => {
  if (!(await isNativePlatform()) || !result.uri) return false;
  try {
    const { Share } = await import("@capacitor/share");
    await Share.share({ title, files: [result.uri], dialogTitle: title });
    return true;
  } catch (err) {
    console.warn("تعذّرت مشاركة الملف:", err);
    return false;
  }
};

/**
 * نسخة أمان تلقائية قبل أي عملية خطيرة (ترحيل شامل / استعادة / مسح).
 * تُكتب في مجلد النسخ ولا تُعرض للمستخدم إلا عند الفشل.
 */
export const createSafetySnapshot = async (): Promise<SaveResult | null> => {
  try {
    const snapshot = await createSnapshot();
    const fileName = `auto-${snapshotFileName(new Date(), snapshot.owner_id)}`;
    const result = await writeTextToVisibleFolder(fileName, JSON.stringify(snapshot));
    await recordBackupTime().catch(() => undefined);
    return result;
  } catch (err) {
    console.warn("تعذّر إنشاء نسخة الأمان التلقائية:", err);
    return null;
  }
};

/** عدد صفوف الجداول المحلية — يُعرض في لوحة حالة المزامنة. */
export const getLocalCounts = () => getLocalRowCounts(ALL_SNAPSHOT_TABLES);

/** يضمن أن اتصال القاعدة مفتوح (يُستعمل قبل عمليات النسخ من الواجهات). */
export const ensureDatabaseReady = async () => {
  assertBrowser();
  await getDB();
  await persistNow();
};

/**
 * يقرأ ملف JSON الملتقط ويرجع عدد صفوف كل جزء قبل الاستعادة (لعرض الأجزاء
 * في نافذة الاختيار). ملف `.db` لا يُفتح قبل الاستعادة، فيرجع null.
 */
export const describePickedFile = (file: PickedFile): Record<string, number> | null => {
  if (file.kind !== "json") return null;
  const parsed = parseSnapshot(file.text);
  if (!parsed.ok) throw new Error(parsed.error);
  return groupRowCounts(parsed.snapshot);
};
