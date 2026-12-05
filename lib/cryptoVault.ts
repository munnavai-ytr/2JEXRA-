'use client';

/**
 * BYOK Security Vault
 * Encrypts the user's Gemini API key with Web Crypto (AES-GCM, 256-bit)
 * using a non-extractable CryptoKey stored in IndexedDB.
 * Plaintext keys are never written to localStorage or sent to Supabase.
 */

import {
  buildOutlineItem,
  extractSectionKeywords,
  hashSkillText,
  splitTextIntoSections,
} from './skillChunker';
import type {
  ExportedVideoRecord,
  ProjectRecord,
  SkillKeywordEntry,
  SkillMetaRecord,
  SkillOutlineItem,
  SkillSectionRecord,
} from './types';

const DB_NAME = 'jexra-secure-db';
const DB_VERSION = 5;
const KEYSTORE_NAME = 'crypto_keys';
const VAULT_NAME = 'encrypted_vault';
const CACHE_NAME = 'app_cache';
const IMAGES_NAME = 'uploaded_images';
const LOCAL_PROJECTS_NAME = 'local_projects';
const THUMBNAILS_NAME = 'project_thumbnails';
const EXPORTS_NAME = 'exports';
const SKILLS_NAME = 'skills';
const SKILL_METAS_NAME = 'skill_metas';
const SKILL_SECTIONS_NAME = 'skill_sections';

const MASTER_KEY_ID = 'jexra-byok-master-key';
const GEMINI_KEY_ID = 'gemini-api-key';

interface StoredImageRecord {
  id: string;
  blob: Blob;
  name: string;
  mimeType: string;
  updatedAt: string;
}

export interface LocalProjectRecord extends ProjectRecord {
  synced: boolean;
  updatedAt: string;
  syncError?: string;
}

interface StoredThumbnailRecord {
  projectId: string;
  dataUrl: string;
  updatedAt: string;
}

export interface StoredExportRecord extends ExportedVideoRecord {
  blob: Blob;
}

interface EncryptedPayload {
  id: string;
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
  updatedAt: string;
}

function openVaultDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !window.indexedDB) {
      reject(new Error('IndexedDB is unavailable in this browser.'));
      return;
    }

    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      const tx = request.transaction;
      if (!db.objectStoreNames.contains(KEYSTORE_NAME)) {
        db.createObjectStore(KEYSTORE_NAME, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(VAULT_NAME)) {
        db.createObjectStore(VAULT_NAME, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(CACHE_NAME)) {
        db.createObjectStore(CACHE_NAME, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(IMAGES_NAME)) {
        db.createObjectStore(IMAGES_NAME, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(LOCAL_PROJECTS_NAME)) {
        db.createObjectStore(LOCAL_PROJECTS_NAME, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(THUMBNAILS_NAME)) {
        db.createObjectStore(THUMBNAILS_NAME, { keyPath: 'projectId' });
      }
      if (!db.objectStoreNames.contains(EXPORTS_NAME)) {
        db.createObjectStore(EXPORTS_NAME, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(SKILL_METAS_NAME)) {
        db.createObjectStore(SKILL_METAS_NAME, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(SKILL_SECTIONS_NAME)) {
        const secStore = db.createObjectStore(SKILL_SECTIONS_NAME, { keyPath: 'id' });
        secStore.createIndex('skillId', 'skillId', { unique: false });
      }

      // Migrate v4 legacy `skills` store into v5 chunked `skill_metas` + `skill_sections`
      if (tx && db.objectStoreNames.contains(SKILLS_NAME)) {
        try {
          const legacyStore = tx.objectStore(SKILLS_NAME);
          const getAllReq = legacyStore.getAll();
          getAllReq.onsuccess = () => {
            const legacyRows = (getAllReq.result as Array<Record<string, unknown>>) ?? [];
            if (legacyRows.length === 0) return;

            const metasStore = tx.objectStore(SKILL_METAS_NAME);
            const sectionsStore = tx.objectStore(SKILL_SECTIONS_NAME);

            for (const row of legacyRows) {
              if (!row || typeof row.id !== 'string' || !row.id) continue;
              if (row.deleted) continue;

              const rawText =
                typeof row.polishingPrompt === 'string' && row.polishingPrompt.trim()
                  ? row.polishingPrompt.trim()
                  : typeof row.description === 'string' && row.description.trim()
                    ? row.description.trim()
                    : '';
              if (!rawText) continue;

              const sections = splitTextIntoSections({
                skillId: row.id,
                fileName: 'skill.md',
                text: rawText,
              });
              if (sections.length === 0) continue;

              const outline: SkillOutlineItem[] = sections.map(buildOutlineItem);
              const keywordIndex: SkillKeywordEntry[] = sections.map((sec) => ({
                sectionId: sec.id,
                keywords: extractSectionKeywords(sec.text, sec.title),
              }));
              const totalBytes = new TextEncoder().encode(rawText).byteLength;
              const now = new Date().toISOString();

              const meta: SkillMetaRecord = {
                id: row.id,
                name:
                  typeof row.name === 'string' && row.name.trim()
                    ? row.name.trim().slice(0, 100)
                    : 'Migrated Skill',
                fileNames: ['skill.md'],
                totalBytes,
                sectionCount: sections.length,
                outline,
                keywordIndex,
                contentHash: hashSkillText(rawText),
                createdAt: typeof row.createdAt === 'string' ? row.createdAt : now,
                updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : now,
              };

              for (const sec of sections) {
                sectionsStore.put(sec);
              }
              metasStore.put(meta);
            }
          };
        } catch {
          // Non-fatal migration error
        }
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB.'));
  });
}

function idbGet<T>(db: IDBDatabase, storeName: string, key: string): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

function idbPut<T>(db: IDBDatabase, storeName: string, value: T): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.put(value);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

function idbDelete(db: IDBDatabase, storeName: string, key: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.delete(key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

function idbGetAll<T>(db: IDBDatabase, storeName: string): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.getAll();
    req.onsuccess = () => resolve((req.result as T[]) ?? []);
    req.onerror = () => reject(req.error);
  });
}

function idbClear(db: IDBDatabase, storeName: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.clear();
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function getOrCreateMasterKey(db: IDBDatabase): Promise<CryptoKey> {
  if (!window.crypto?.subtle) {
    throw new Error('Web Crypto API is unavailable in this context (HTTPS required).');
  }

  const existing = await idbGet<{ id: string; key: CryptoKey }>(db, KEYSTORE_NAME, MASTER_KEY_ID);
  if (existing?.key) {
    return existing.key;
  }

  const key = await window.crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false, // non-extractable
    ['encrypt', 'decrypt']
  );

  await idbPut(db, KEYSTORE_NAME, { id: MASTER_KEY_ID, key });
  return key;
}

export async function saveEncryptedApiKey(rawKey: string): Promise<void> {
  const trimmed = rawKey.trim();
  if (!trimmed) {
    throw new Error('API key cannot be empty.');
  }

  const db = await openVaultDB();
  try {
    const masterKey = await getOrCreateMasterKey(db);
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(trimmed);
    const ciphertext = await window.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      masterKey,
      encoded
    );

    const payload: EncryptedPayload = {
      id: GEMINI_KEY_ID,
      iv,
      ciphertext,
      updatedAt: new Date().toISOString(),
    };

    await idbPut(db, VAULT_NAME, payload);
  } finally {
    db.close();
  }
}

export async function loadEncryptedApiKey(): Promise<string | null> {
  if (typeof window === 'undefined' || !window.indexedDB || !window.crypto?.subtle) {
    return null;
  }

  const db = await openVaultDB();
  try {
    const payload = await idbGet<EncryptedPayload>(db, VAULT_NAME, GEMINI_KEY_ID);
    if (!payload) return null;

    const keyRecord = await idbGet<{ id: string; key: CryptoKey }>(db, KEYSTORE_NAME, MASTER_KEY_ID);
    if (!keyRecord?.key) return null;

    const iv = payload.iv instanceof Uint8Array ? payload.iv : new Uint8Array(payload.iv);
    const decrypted = await window.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      keyRecord.key,
      payload.ciphertext
    );

    return new TextDecoder().decode(decrypted);
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export async function hasStoredApiKey(): Promise<{ exists: boolean; updatedAt: string | null }> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return { exists: false, updatedAt: null };
  }
  const db = await openVaultDB();
  try {
    const payload = await idbGet<EncryptedPayload>(db, VAULT_NAME, GEMINI_KEY_ID);
    return {
      exists: Boolean(payload?.ciphertext),
      updatedAt: payload?.updatedAt ?? null,
    };
  } catch {
    return { exists: false, updatedAt: null };
  } finally {
    db.close();
  }
}

export async function clearEncryptedApiKey(): Promise<void> {
  const db = await openVaultDB();
  try {
    await idbDelete(db, VAULT_NAME, GEMINI_KEY_ID);
  } finally {
    db.close();
  }
}

export async function saveCachedValue<T>(id: string, value: T): Promise<void> {
  if (typeof window === 'undefined' || !window.indexedDB) return;
  const db = await openVaultDB();
  try {
    await idbPut(db, CACHE_NAME, { id, value, updatedAt: new Date().toISOString() });
  } finally {
    db.close();
  }
}

export async function loadCachedValue<T>(id: string): Promise<T | null> {
  if (typeof window === 'undefined' || !window.indexedDB) return null;
  const db = await openVaultDB();
  try {
    const row = await idbGet<{ id: string; value: T }>(db, CACHE_NAME, id);
    return row?.value ?? null;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export async function getStorageMetrics(): Promise<{
  usedBytes: number;
  quotaBytes: number;
  localStorageBytes: number;
}> {
  let localStorageBytes = 0;
  if (typeof window !== 'undefined' && window.localStorage) {
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i) ?? '';
      const v = window.localStorage.getItem(k) ?? '';
      localStorageBytes += (k.length + v.length) * 2;
    }
  }

  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    try {
      const estimate = await navigator.storage.estimate();
      return {
        usedBytes: estimate.usage ?? localStorageBytes,
        quotaBytes: estimate.quota ?? 0,
        localStorageBytes,
      };
    } catch {
      // Fallback below
    }
  }

  return {
    usedBytes: localStorageBytes,
    quotaBytes: 0,
    localStorageBytes,
  };
}

export async function clearAppCache(options?: { clearApiKey?: boolean }): Promise<void> {
  if (typeof window === 'undefined') return;

  const db = await openVaultDB();
  try {
    await idbClear(db, CACHE_NAME);
    await idbClear(db, THUMBNAILS_NAME);
    if (options?.clearApiKey) {
      await idbClear(db, VAULT_NAME);
    }
  } finally {
    db.close();
  }

  if ('caches' in window) {
    const keys = await window.caches.keys();
    await Promise.all(keys.map((k) => window.caches.delete(k)));
  }
}

export async function saveUploadedImageBlob(
  imageId: string,
  blob: Blob,
  name: string
): Promise<void> {
  if (typeof window === 'undefined' || !window.indexedDB) return;
  const db = await openVaultDB();
  try {
    const record: StoredImageRecord = {
      id: imageId,
      blob,
      name,
      mimeType: blob.type || 'image/png',
      updatedAt: new Date().toISOString(),
    };
    await idbPut(db, IMAGES_NAME, record);
  } finally {
    db.close();
  }
}

export async function loadUploadedImageBlob(
  imageId: string
): Promise<{ blob: Blob; name: string; mimeType: string } | null> {
  if (typeof window === 'undefined' || !window.indexedDB || !imageId) return null;
  const db = await openVaultDB();
  try {
    const row = await idbGet<StoredImageRecord>(db, IMAGES_NAME, imageId);
    if (!row?.blob) return null;
    return {
      blob: row.blob,
      name: row.name,
      mimeType: row.mimeType,
    };
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export async function deleteUploadedImageBlob(imageId: string): Promise<void> {
  if (typeof window === 'undefined' || !window.indexedDB || !imageId) return;
  const db = await openVaultDB();
  try {
    await idbDelete(db, IMAGES_NAME, imageId);
  } finally {
    db.close();
  }
}

// ============================================================================
// Local Projects Store (Offline / Sync Queue Backup)
// ============================================================================

export async function saveLocalProject(record: LocalProjectRecord): Promise<void> {
  if (typeof window === 'undefined' || !window.indexedDB) return;
  const db = await openVaultDB();
  try {
    await idbPut(db, LOCAL_PROJECTS_NAME, record);
  } finally {
    db.close();
  }
}

export async function loadLocalProjects(userId: string): Promise<LocalProjectRecord[]> {
  if (typeof window === 'undefined' || !window.indexedDB || !userId) return [];
  const db = await openVaultDB();
  try {
    const all = await idbGetAll<LocalProjectRecord>(db, LOCAL_PROJECTS_NAME);
    return all
      .filter((p) => p.user_id === userId)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  } catch {
    return [];
  } finally {
    db.close();
  }
}

export async function deleteLocalProject(projectId: string): Promise<void> {
  if (typeof window === 'undefined' || !window.indexedDB || !projectId) return;
  const db = await openVaultDB();
  try {
    await idbDelete(db, LOCAL_PROJECTS_NAME, projectId);
  } finally {
    db.close();
  }
}

// ============================================================================
// Project Thumbnails Cache
// ============================================================================

export async function saveProjectThumbnail(projectId: string, dataUrl: string): Promise<void> {
  if (typeof window === 'undefined' || !window.indexedDB || !projectId || !dataUrl) return;
  const db = await openVaultDB();
  try {
    const row: StoredThumbnailRecord = {
      projectId,
      dataUrl,
      updatedAt: new Date().toISOString(),
    };
    await idbPut(db, THUMBNAILS_NAME, row);
  } finally {
    db.close();
  }
}

export async function loadProjectThumbnail(projectId: string): Promise<string | null> {
  if (typeof window === 'undefined' || !window.indexedDB || !projectId) return null;
  const db = await openVaultDB();
  try {
    const row = await idbGet<StoredThumbnailRecord>(db, THUMBNAILS_NAME, projectId);
    return row?.dataUrl ?? null;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export async function loadAllProjectThumbnails(): Promise<Record<string, string>> {
  if (typeof window === 'undefined' || !window.indexedDB) return {};
  const db = await openVaultDB();
  try {
    const all = await idbGetAll<StoredThumbnailRecord>(db, THUMBNAILS_NAME);
    const map: Record<string, string> = {};
    for (const row of all) {
      map[row.projectId] = row.dataUrl;
    }
    return map;
  } catch {
    return {};
  } finally {
    db.close();
  }
}

export async function deleteProjectThumbnail(projectId: string): Promise<void> {
  if (typeof window === 'undefined' || !window.indexedDB || !projectId) return;
  const db = await openVaultDB();
  try {
    await idbDelete(db, THUMBNAILS_NAME, projectId);
  } finally {
    db.close();
  }
}

// ============================================================================
// Exported Videos Store ("Exports")
// ============================================================================

export async function saveExportedVideo(record: StoredExportRecord): Promise<void> {
  if (typeof window === 'undefined' || !window.indexedDB) return;
  const db = await openVaultDB();
  try {
    await idbPut(db, EXPORTS_NAME, record);
  } finally {
    db.close();
  }
}

export async function loadExportsForProject(
  projectId: string
): Promise<ExportedVideoRecord[]> {
  if (typeof window === 'undefined' || !window.indexedDB || !projectId) return [];
  const db = await openVaultDB();
  try {
    const all = await idbGetAll<StoredExportRecord>(db, EXPORTS_NAME);
    return all
      .filter((item) => item.projectId === projectId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map((item) => ({
        id: item.id,
        projectId: item.projectId,
        title: item.title,
        filename: item.filename,
        mimeType: item.mimeType,
        sizeBytes: item.sizeBytes,
        width: item.width,
        height: item.height,
        fps: item.fps,
        duration: item.duration,
        engine: item.engine,
        createdAt: item.createdAt,
      }));
  } catch {
    return [];
  } finally {
    db.close();
  }
}

export async function loadAllExports(): Promise<ExportedVideoRecord[]> {
  if (typeof window === 'undefined' || !window.indexedDB) return [];
  const db = await openVaultDB();
  try {
    const all = await idbGetAll<StoredExportRecord>(db, EXPORTS_NAME);
    return all
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map((item) => ({
        id: item.id,
        projectId: item.projectId,
        title: item.title,
        filename: item.filename,
        mimeType: item.mimeType,
        sizeBytes: item.sizeBytes,
        width: item.width,
        height: item.height,
        fps: item.fps,
        duration: item.duration,
        engine: item.engine,
        createdAt: item.createdAt,
      }));
  } catch {
    return [];
  } finally {
    db.close();
  }
}

export async function loadExportedVideoBlob(exportId: string): Promise<StoredExportRecord | null> {
  if (typeof window === 'undefined' || !window.indexedDB || !exportId) return null;
  const db = await openVaultDB();
  try {
    const row = await idbGet<StoredExportRecord>(db, EXPORTS_NAME, exportId);
    return row ?? null;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export async function migrateExportsProjectId(oldId: string, newId: string): Promise<void> {
  if (typeof window === 'undefined' || !window.indexedDB || !oldId || !newId || oldId === newId) {
    return;
  }
  const db = await openVaultDB();
  try {
    const all = await idbGetAll<StoredExportRecord>(db, EXPORTS_NAME);
    for (const item of all) {
      if (item.projectId === oldId) {
        await idbPut(db, EXPORTS_NAME, { ...item, projectId: newId });
      }
    }
  } finally {
    db.close();
  }
}

export async function deleteExportedVideo(exportId: string): Promise<void> {
  if (typeof window === 'undefined' || !window.indexedDB || !exportId) return;
  const db = await openVaultDB();
  try {
    await idbDelete(db, EXPORTS_NAME, exportId);
  } finally {
    db.close();
  }
}

// ============================================================================
// Device-Only Chunked Skills Store (skill_metas + skill_sections)
// ============================================================================

function wrapStorageWriteError(err: unknown): Error {
  if (
    err instanceof DOMException &&
    (err.name === 'QuotaExceededError' || err.code === 22)
  ) {
    return new Error(
      'Not enough storage space on this device to save this Skill.'
    );
  }
  if (err instanceof Error && /quota/i.test(err.message)) {
    return new Error(
      'Not enough storage space on this device to save this Skill.'
    );
  }
  return err instanceof Error ? err : new Error('Could not write Skill to device storage.');
}

export async function loadLocalSkillMetas(): Promise<SkillMetaRecord[]> {
  if (typeof window === 'undefined' || !window.indexedDB) return [];
  const db = await openVaultDB();
  try {
    const all = await idbGetAll<SkillMetaRecord>(db, SKILL_METAS_NAME);
    return all.sort(
      (a, b) => Date.parse(b.updatedAt || '') - Date.parse(a.updatedAt || '')
    );
  } catch {
    return [];
  } finally {
    db.close();
  }
}

export async function loadLocalSkillMeta(
  skillId: string
): Promise<SkillMetaRecord | null> {
  if (typeof window === 'undefined' || !window.indexedDB || !skillId) return null;
  const db = await openVaultDB();
  try {
    const meta = await idbGet<SkillMetaRecord>(db, SKILL_METAS_NAME, skillId);
    return meta ?? null;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export async function loadSkillSections(
  skillId: string,
  sectionIds?: readonly string[]
): Promise<SkillSectionRecord[]> {
  if (typeof window === 'undefined' || !window.indexedDB || !skillId) return [];
  const db = await openVaultDB();
  try {
    const rows = await new Promise<SkillSectionRecord[]>((resolve, reject) => {
      const tx = db.transaction(SKILL_SECTIONS_NAME, 'readonly');
      const store = tx.objectStore(SKILL_SECTIONS_NAME);
      const index = store.index('skillId');
      const req = index.getAll(IDBKeyRange.only(skillId));
      req.onsuccess = () => resolve((req.result as SkillSectionRecord[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    const wanted = sectionIds && sectionIds.length > 0 ? new Set(sectionIds) : null;
    const filtered = wanted ? rows.filter((r) => wanted.has(r.id)) : rows;
    return filtered.sort((a, b) => a.index - b.index);
  } catch {
    return [];
  } finally {
    db.close();
  }
}

export async function putSkillSectionsBatch(
  sections: readonly SkillSectionRecord[]
): Promise<void> {
  if (typeof window === 'undefined' || !window.indexedDB || sections.length === 0) return;
  const db = await openVaultDB();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SKILL_SECTIONS_NAME, 'readwrite');
      const store = tx.objectStore(SKILL_SECTIONS_NAME);
      for (const sec of sections) {
        store.put(sec);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(wrapStorageWriteError(tx.error));
      tx.onabort = () => reject(wrapStorageWriteError(tx.error));
    });
  } catch (err) {
    throw wrapStorageWriteError(err);
  } finally {
    db.close();
  }
}

export async function putSkillMeta(meta: SkillMetaRecord): Promise<void> {
  if (typeof window === 'undefined' || !window.indexedDB) return;
  const db = await openVaultDB();
  try {
    await idbPut(db, SKILL_METAS_NAME, meta);
  } catch (err) {
    throw wrapStorageWriteError(err);
  } finally {
    db.close();
  }
}

export async function deleteSkillSections(skillId: string): Promise<void> {
  if (typeof window === 'undefined' || !window.indexedDB || !skillId) return;
  const db = await openVaultDB();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SKILL_SECTIONS_NAME, 'readwrite');
      const store = tx.objectStore(SKILL_SECTIONS_NAME);
      const index = store.index('skillId');
      const keysReq = index.getAllKeys(IDBKeyRange.only(skillId));
      keysReq.onsuccess = () => {
        const keys = keysReq.result ?? [];
        for (const k of keys) {
          store.delete(k);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function renameLocalSkill(
  skillId: string,
  newName: string
): Promise<SkillMetaRecord | null> {
  if (typeof window === 'undefined' || !window.indexedDB || !skillId) return null;
  const db = await openVaultDB();
  try {
    const existing = await idbGet<SkillMetaRecord>(db, SKILL_METAS_NAME, skillId);
    if (!existing) return null;
    const updated: SkillMetaRecord = {
      ...existing,
      name: newName.trim().slice(0, 100),
      updatedAt: new Date().toISOString(),
    };
    await idbPut(db, SKILL_METAS_NAME, updated);
    return updated;
  } finally {
    db.close();
  }
}

export async function deleteLocalSkill(skillId: string): Promise<void> {
  if (typeof window === 'undefined' || !window.indexedDB || !skillId) return;
  const db = await openVaultDB();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([SKILL_METAS_NAME, SKILL_SECTIONS_NAME], 'readwrite');
      tx.objectStore(SKILL_METAS_NAME).delete(skillId);
      const secStore = tx.objectStore(SKILL_SECTIONS_NAME);
      const index = secStore.index('skillId');
      const keysReq = index.getAllKeys(IDBKeyRange.only(skillId));
      keysReq.onsuccess = () => {
        const keys = keysReq.result ?? [];
        for (const k of keys) {
          secStore.delete(k);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
