/**
 * Storage Service
 * High-capacity IndexedDB storage with fallback to localStorage.
 * Handles cards, hierarchical groups, settings, review history, and JSON Import/Export.
 */

import { getSampleData, createDefaultSettings, sanitizeCardImages } from './models.js';
import { getDateString, addDays } from './srs.js';
import { getSubgroupIdsSync } from './utils.js';

const DB_NAME = 'FlashCardsDB';
const DB_VERSION = 1;

class StorageService {
  constructor() {
    this.db = null;
    this._initPromise = null;
    this.isIndexedDBAvailable = typeof indexedDB !== 'undefined';
  }

  async init() {
    if (this._initPromise) return this._initPromise;
    this._initPromise = this._doInit();
    return this._initPromise;
  }

  async _doInit() {
    if (!this.isIndexedDBAvailable) {
      console.warn('IndexedDB not available, falling back to localStorage');
      this._initLocalStorage();
      return;
    }

    try {
      if (!this.db) {
        this.db = await this._openDB();
      }

      // Check if DB is empty, if so seed sample data
      const cards = await this.getCards();
      const groups = await this.getGroups();
      if (cards.length === 0 && groups.length === 0) {
        await this.seedInitialData();
      }

      // Clean & sanitize cards with attached images (extracting raw <img> HTML to card.images)
      await this._sanitizeStoredCardImages();

      // Request persistent storage protection against browser eviction
      await this.requestPersistence();
    } catch (err) {
      console.error('Failed to initialize IndexedDB, falling back to localStorage:', err);
      this.isIndexedDBAvailable = false;
      this._initLocalStorage();
    }
  }

  async requestPersistence() {
    if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.persist) {
      try {
        const isPersisted = await navigator.storage.persist();
        return isPersisted;
      } catch (e) {
        console.warn('[Storage] Persistence request warning:', e);
      }
    }
    return false;
  }

  async getStorageEstimate() {
    if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.estimate) {
      try {
        const estimate = await navigator.storage.estimate();
        const usageMB = Math.round((estimate.usage || 0) / (1024 * 1024) * 10) / 10;
        const quotaMB = Math.round((estimate.quota || 0) / (1024 * 1024));
        return {
          usageBytes: estimate.usage || 0,
          quotaBytes: estimate.quota || 0,
          usageMB,
          quotaMB,
          percent: estimate.quota ? Math.round((estimate.usage / estimate.quota) * 100) : 0
        };
      } catch (e) {
        return null;
      }
    }
    return null;
  }

  _openDB() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains('cards')) {
          const cardStore = db.createObjectStore('cards', { keyPath: 'id' });
          cardStore.createIndex('groupId', 'groupId', { unique: false });
          cardStore.createIndex('type', 'type', { unique: false });
        }
        if (!db.objectStoreNames.contains('groups')) {
          const groupStore = db.createObjectStore('groups', { keyPath: 'id' });
          groupStore.createIndex('parentId', 'parentId', { unique: false });
        }
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('reviews')) {
          const reviewStore = db.createObjectStore('reviews', { keyPath: 'id', autoIncrement: true });
          reviewStore.createIndex('cardId', 'cardId', { unique: false });
          reviewStore.createIndex('date', 'date', { unique: false });
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async seedInitialData() {
    const { groups, cards } = getSampleData();
    await this.saveGroups(groups);
    await this.saveCards(cards);
    await this.saveSettings(createDefaultSettings());
  }

  // --- Cards API ---
  async getCards(groupId = null, includeSubgroups = false) {
    if (!this.isIndexedDBAvailable) {
      return this._lsGetCards(groupId, includeSubgroups);
    }
    const all = await this._getAllFromStore('cards');
    if (!groupId) return all;

    if (!includeSubgroups) {
      return all.filter(c => c.groupId === groupId);
    }

    const groupIds = await this.getSubgroupIds(groupId);
    groupIds.add(groupId);
    return all.filter(c => groupIds.has(c.groupId));
  }

  async getCard(id) {
    if (!this.isIndexedDBAvailable) return this._lsGetCard(id);
    return this._getByKey('cards', id);
  }

  async saveCard(card) {
    const cleanCard = sanitizeCardImages({ ...card });
    cleanCard.updatedAt = new Date().toISOString();
    if (!this.isIndexedDBAvailable) return this._lsSaveCard(cleanCard);
    return this._putInStore('cards', cleanCard);
  }

  async saveCards(cards = []) {
    if (!Array.isArray(cards) || cards.length === 0) return [];
    const now = new Date().toISOString();
    const cleanCards = cards.map(c => {
      const cleaned = sanitizeCardImages({ ...c });
      cleaned.updatedAt = now;
      return cleaned;
    });
    if (!this.isIndexedDBAvailable) {
      for (const c of cleanCards) {
        this._lsSaveCard(c);
      }
      return cleanCards;
    }
    await this._putManyInStore('cards', cleanCards);
    return cleanCards;
  }

  async deleteCard(id) {
    if (!this.isIndexedDBAvailable) return this._lsDeleteCard(id);
    return this._deleteFromStore('cards', id);
  }

  // --- Groups API ---
  async getGroups() {
    if (!this.isIndexedDBAvailable) return this._lsGetGroups();
    return this._getAllFromStore('groups');
  }

  async getGroup(id) {
    if (!this.isIndexedDBAvailable) return this._lsGetGroup(id);
    return this._getByKey('groups', id);
  }

  async saveGroup(group) {
    if (!this.isIndexedDBAvailable) return this._lsSaveGroup(group);
    return this._putInStore('groups', group);
  }

  async saveGroups(groups = []) {
    if (!Array.isArray(groups) || groups.length === 0) return [];
    if (!this.isIndexedDBAvailable) {
      for (const g of groups) {
        this._lsSaveGroup(g);
      }
      return groups;
    }
    await this._putManyInStore('groups', groups);
    return groups;
  }

  async deleteGroup(id, deleteCards = true) {
    const groups = await this.getGroups();
    const subgroupIds = getSubgroupIdsSync(id, groups);
    const allTargetGroupIds = new Set([id, ...subgroupIds]);

    if (!this.isIndexedDBAvailable) {
      this._lsDeleteGroups(allTargetGroupIds, deleteCards);
      return;
    }

    for (const gId of allTargetGroupIds) {
      await this._deleteFromStore('groups', gId);
    }

    const allCards = await this.getCards();
    const cardsToUpdate = [];
    for (const card of allCards) {
      if (allTargetGroupIds.has(card.groupId)) {
        if (deleteCards) {
          await this.deleteCard(card.id);
        } else {
          card.groupId = null;
          cardsToUpdate.push(card);
        }
      }
    }
    if (cardsToUpdate.length > 0) {
      await this.saveCards(cardsToUpdate);
    }

    // Also clean deleted group IDs from focusedGroupIds if present
    const settings = await this.getSettings();
    if (settings && Array.isArray(settings.focusedGroupIds)) {
      const filteredFocus = settings.focusedGroupIds.filter(gid => !allTargetGroupIds.has(gid));
      if (filteredFocus.length !== settings.focusedGroupIds.length) {
        settings.focusedGroupIds = filteredFocus;
        await this.saveSettings(settings);
      }
    }
  }

  async getSubgroupIds(groupId) {
    const groups = await this.getGroups();
    return getSubgroupIdsSync(groupId, groups);
  }

  /**
   * Reset review progress for cards in a group (and optional sub-groups)
   */
  async resetReviewData(groupId = null, includeSubgroups = true) {
    const todayStr = getDateString();
    const cards = await this.getCards(groupId, includeSubgroups);
    if (cards.length === 0) return 0;

    for (const card of cards) {
      card.srs = {
        state: 'new',
        interval: 0,
        easeFactor: 2.5,
        reps: 0,
        lapses: 0,
        consecutiveGoods: 0,
        dueDate: todayStr,
        lastReviewed: null
      };
      card.boxSrs = {};
      card.clozeSrs = {};
      card.reversibleSrs = {};
    }

    await this.saveCards(cards);
    return cards.length;
  }

  /**
   * Reset review progress for a single card
   */
  async resetCardReviewData(cardId) {
    const card = await this.getCard(cardId);
    if (!card) return null;
    const todayStr = getDateString();
    card.srs = {
      state: 'new',
      interval: 0,
      easeFactor: 2.5,
      reps: 0,
      lapses: 0,
      consecutiveGoods: 0,
      dueDate: todayStr,
      lastReviewed: null
    };
    card.boxSrs = {};
    card.clozeSrs = {};
    card.reversibleSrs = {};
    await this.saveCard(card);
    return card;
  }

  // --- Settings API ---
  async getSettings() {
    let settings;
    if (!this.isIndexedDBAvailable) {
      settings = this._lsGetSettings();
    } else {
      const res = await this._getByKey('settings', 'user_settings');
      settings = res ? res.value : createDefaultSettings();
    }
    const today = getDateString();
    if (settings && settings.lastActiveDate !== today) {
      settings.cardsReviewedToday = 0;
      const yesterday = addDays(-1, today);
      if (settings.lastActiveDate && settings.lastActiveDate !== yesterday) {
        settings.streak = 0;
      }
      if (this.isIndexedDBAvailable) {
        await this.saveSettings(settings);
      }
    }
    return settings;
  }

  async saveSettings(settings) {
    if (!this.isIndexedDBAvailable) return this._lsSaveSettings(settings);
    return this._putInStore('settings', { key: 'user_settings', value: settings });
  }

  // --- Review Logging & Undo ---
  async logReview(cardId, rating, oldSrs, newSrs, reviewItemId = null) {
    const today = getDateString();
    const log = {
      id: `rev_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
      cardId,
      reviewItemId: reviewItemId || cardId,
      rating,
      date: today,
      timestamp: new Date().toISOString(),
      oldInterval: oldSrs ? oldSrs.interval : 0,
      newInterval: newSrs ? newSrs.interval : 0
    };

    if (this.isIndexedDBAvailable) {
      await this._putInStore('reviews', log);
    } else {
      const logs = JSON.parse(localStorage.getItem('fc_reviews') || '[]');
      logs.push(log);
      localStorage.setItem('fc_reviews', JSON.stringify(logs));
    }

    // Update settings daily count and streak
    const settings = await this.getSettings();
    if (settings.lastActiveDate !== today) {
      const yesterdayStr = addDays(-1, today);
      if (settings.lastActiveDate === yesterdayStr) {
        settings.streak = (settings.streak || 0) + 1;
      } else {
        settings.streak = 1;
      }
      settings.lastActiveDate = today;
      settings.cardsReviewedToday = 1;
    } else {
      settings.cardsReviewedToday = (settings.cardsReviewedToday || 0) + 1;
    }
    await this.saveSettings(settings);
    return log;
  }

  /**
   * Undo a logged review: restores the parent card snapshot, deletes the review log, and decrements today's count
   */
  async undoReview(previousCardSnapshot, logId) {
    if (previousCardSnapshot) {
      await this.saveCard(previousCardSnapshot);
    }
    if (logId) {
      if (this.isIndexedDBAvailable) {
        await this._deleteFromStore('reviews', logId);
      } else {
        const logs = JSON.parse(localStorage.getItem('fc_reviews') || '[]').filter(l => l.id !== logId);
        localStorage.setItem('fc_reviews', JSON.stringify(logs));
      }
    }
    const settings = await this.getSettings();
    if (settings && settings.cardsReviewedToday > 0) {
      settings.cardsReviewedToday = Math.max(0, settings.cardsReviewedToday - 1);
      await this.saveSettings(settings);
    }
  }

  async getReviewLogs() {
    if (!this.isIndexedDBAvailable) {
      return JSON.parse(localStorage.getItem('fc_reviews') || '[]');
    }
    return this._getAllFromStore('reviews');
  }

  async _sanitizeStoredCardImages() {
    try {
      const cards = await this.getCards();
      const cardsToSave = [];
      for (const c of cards) {
        const hasImgTag = (c.front && typeof c.front === 'string' && c.front.includes('<img')) ||
                          (c.back && typeof c.back === 'string' && c.back.includes('<img')) ||
                          (c.clozeText && typeof c.clozeText === 'string' && c.clozeText.includes('<img'));
        const needsImageInit = c.imageUrl && c.type !== 'image_occlusion' && (!Array.isArray(c.images) || c.images.length === 0);
        const isCloze = c.type === 'cloze' || (c.clozeText && c.clozeText.trim().length > 0);
        const needsClozeMigration = isCloze && c.clozeMode !== 'hide_one_guess_one';

        if (hasImgTag || needsImageInit || needsClozeMigration) {
          const cleaned = sanitizeCardImages({ ...c });
          if (needsClozeMigration) {
            cleaned.clozeMode = 'hide_one_guess_one';
          }
          cardsToSave.push(cleaned);
        }
      }
      if (cardsToSave.length > 0) {
        await this.saveCards(cardsToSave);
      }
    } catch (err) {
      console.warn('[Storage] Error during card image sanitization:', err);
    }
  }

  // --- Import / Export ---
  async exportData(targetGroupId = null) {
    const allGroups = await this.getGroups();
    const allCards = await this.getCards();
    const settings = await this.getSettings();

    let exportGroups = allGroups;
    let exportCards = allCards;

    if (targetGroupId) {
      const subgroupIds = getSubgroupIdsSync(targetGroupId, allGroups);
      const targetIds = new Set([targetGroupId, ...subgroupIds]);
      exportGroups = allGroups.filter(g => targetIds.has(g.id));
      exportCards = allCards.filter(c => targetIds.has(c.groupId));
    }

    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      targetGroupId,
      groups: exportGroups,
      cards: exportCards,
      settings: targetGroupId ? undefined : settings
    };
  }

  async importData(data, mode = 'merge') {
    if (!data || !Array.isArray(data.cards) || !Array.isArray(data.groups)) {
      throw new Error('Invalid backup file format.');
    }

    if (mode === 'replace') {
      await this.clearAll();
    }

    const existingGroups = await this.getGroups();
    const existingGroupMap = new Map(existingGroups.map(g => [g.id, g]));
    const groupsToSave = data.groups.map(g =>
      (mode === 'merge' && existingGroupMap.has(g.id))
        ? { ...existingGroupMap.get(g.id), ...g }
        : g
    );
    await this.saveGroups(groupsToSave);

    const existingCards = await this.getCards();
    const existingCardMap = new Map(existingCards.map(c => [c.id, c]));
    const cardsToSave = data.cards.map(c =>
      (mode === 'merge' && existingCardMap.has(c.id))
        ? { ...existingCardMap.get(c.id), ...c }
        : c
    );
    await this.saveCards(cardsToSave);

    if (data.settings && mode === 'replace') {
      await this.saveSettings(data.settings);
    }

    return {
      groupsCount: data.groups.length,
      cardsCount: data.cards.length
    };
  }

  async clearAll() {
    if (this.isIndexedDBAvailable) {
      await this._clearStore('cards');
      await this._clearStore('groups');
      await this._clearStore('reviews');
    } else {
      localStorage.removeItem('fc_cards');
      localStorage.removeItem('fc_groups');
      localStorage.removeItem('fc_reviews');
    }
  }

  // --- IndexedDB generic helpers ---
  _getAllFromStore(storeName) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  _getByKey(storeName, key) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  _putInStore(storeName, item) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const req = store.put(item);
      req.onsuccess = () => resolve(item);
      req.onerror = () => reject(req.error);
    });
  }

  _putManyInStore(storeName, items) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      for (const item of items) {
        store.put(item);
      }
      tx.oncomplete = () => resolve(items);
      tx.onerror = () => reject(tx.error);
    });
  }

  _deleteFromStore(storeName, key) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const req = store.delete(key);
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    });
  }

  _clearStore(storeName) {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const req = store.clear();
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    });
  }

  // --- LocalStorage fallbacks ---
  _initLocalStorage() {
    if (!localStorage.getItem('fc_cards')) {
      const { groups, cards } = getSampleData();
      localStorage.setItem('fc_groups', JSON.stringify(groups));
      localStorage.setItem('fc_cards', JSON.stringify(cards));
      localStorage.setItem('fc_settings', JSON.stringify(createDefaultSettings()));
    }
  }

  _lsGetCards(groupId = null, includeSubgroups = false) {
    const all = JSON.parse(localStorage.getItem('fc_cards') || '[]');
    if (!groupId) return all;
    if (!includeSubgroups) return all.filter(c => c.groupId === groupId);
    const groups = this._lsGetGroups();
    const subIds = getSubgroupIdsSync(groupId, groups);
    subIds.add(groupId);
    return all.filter(c => subIds.has(c.groupId));
  }

  _lsGetCard(id) {
    const cards = this._lsGetCards();
    return cards.find(c => c.id === id) || null;
  }

  _lsSaveCard(card) {
    const cards = this._lsGetCards();
    const idx = cards.findIndex(c => c.id === card.id);
    if (idx >= 0) {
      cards[idx] = card;
    } else {
      cards.push(card);
    }
    localStorage.setItem('fc_cards', JSON.stringify(cards));
    return card;
  }

  _lsDeleteCard(id) {
    const cards = this._lsGetCards().filter(c => c.id !== id);
    localStorage.setItem('fc_cards', JSON.stringify(cards));
    return true;
  }

  _lsGetGroups() {
    return JSON.parse(localStorage.getItem('fc_groups') || '[]');
  }

  _lsGetGroup(id) {
    return this._lsGetGroups().find(g => g.id === id) || null;
  }

  _lsSaveGroup(group) {
    const groups = this._lsGetGroups();
    const idx = groups.findIndex(g => g.id === group.id);
    if (idx >= 0) {
      groups[idx] = group;
    } else {
      groups.push(group);
    }
    localStorage.setItem('fc_groups', JSON.stringify(groups));
    return group;
  }

  _lsDeleteGroups(targetGroupIds, deleteCards) {
    const groups = this._lsGetGroups().filter(g => !targetGroupIds.has(g.id));
    localStorage.setItem('fc_groups', JSON.stringify(groups));
    if (deleteCards) {
      const cards = this._lsGetCards().filter(c => !targetGroupIds.has(c.groupId));
      localStorage.setItem('fc_cards', JSON.stringify(cards));
    }
  }

  _lsGetSettings() {
    const settings = JSON.parse(localStorage.getItem('fc_settings') || 'null') || createDefaultSettings();
    const today = getDateString();
    if (settings && settings.lastActiveDate !== today) {
      settings.cardsReviewedToday = 0;
      const yesterday = addDays(-1, today);
      if (settings.lastActiveDate && settings.lastActiveDate !== yesterday) {
        settings.streak = 0;
      }
      this._lsSaveSettings(settings);
    }
    return settings;
  }

  _lsSaveSettings(settings) {
    localStorage.setItem('fc_settings', JSON.stringify(settings));
    return settings;
  }
}

export const storage = new StorageService();
