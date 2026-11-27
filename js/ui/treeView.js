/**
 * Hierarchical Tree View & Deck Manager
 * Two-stage animated flow:
 *  1. Centered Full-Width Folders & Decks Explorer (full untruncated names, drag & drop reorganization)
 *  2. Deck Cards View (slides in while deck list slides off to the left into a docked "Folders & Decks" side tab,
 *     with compact auto-height 3-column Masonry card layout).
 */

import { storage } from '../storage.js';
import { isCardDue, formatInterval, getDailyReviewQueue, getDateString } from '../srs.js';
import { getCardCount, getDueCountForCard, getReviewItemsForCard } from '../models.js';
import {
  escapeHtml,
  cleanCardText,
  formatClozePreviewHtml,
  getSubgroupIdsSync,
  getGroupAncestors,
  getGroupIcon,
  getGroupLevelLabel,
  getCardImages,
  openImageLightbox,
  confirmDialog,
  showToast
} from '../utils.js';

export { openImageLightbox };

export class TreeView {
  constructor(container, navigateTo) {
    this.container = container;
    this.navigateTo = navigateTo;
    this.selectedGroupId = null;
    this.viewMode = 'explorer'; // 'explorer' (centered list) | 'cards' (cards view with left side tab)
    this.expandedGroupIds = new Set();
    this.hasInitializedExpansion = false;
    this.draggedGroupId = null;
    this.descendantsOfDragged = null;
    this.dragHoverExpandTimer = null;
    this.statsMode = localStorage.getItem('studyCards_treeStatsMode') || 'full'; // 'full', 'compact', 'hidden'

    // Card Search & Filter state
    this.searchQuery = '';
    this.filterType = 'all';
    this.filterStatus = 'all';
  }

  async render(options = {}) {
    const groups = await storage.getGroups();
    const cards = await storage.getCards();
    const settings = await storage.getSettings();
    const reviewLogs = await storage.getReviewLogs();
    const todayStr = getDateString();

    // Expand root groups by default on first visit so subfolders are immediately visible
    if (!this.hasInitializedExpansion && groups.length > 0) {
      groups.filter(g => !g.parentId).forEach(g => this.expandedGroupIds.add(g.id));
      this.hasInitializedExpansion = true;
    }

    if (options.focusGroupId) {
      this.selectedGroupId = options.focusGroupId;
      this.expandedGroupIds.add(options.focusGroupId);
      this.viewMode = 'cards';
    } else if (options.viewMode) {
      this.viewMode = options.viewMode;
    }

    if ((!this.selectedGroupId || !groups.some(g => g.id === this.selectedGroupId)) && groups.length > 0) {
      this.selectedGroupId = groups[0].id;
      this.expandedGroupIds.add(groups[0].id);
    }

    if (this.selectedGroupId) {
      const ancestors = getGroupAncestors(this.selectedGroupId, groups);
      ancestors.forEach(a => this.expandedGroupIds.add(a.id));
    }

    // Build hierarchy with order-awareness
    const sortedGroups = [...groups].sort((a, b) => {
      const orderA = typeof a.order === 'number' ? a.order : 0;
      const orderB = typeof b.order === 'number' ? b.order : 0;
      if (orderA !== orderB) return orderA - orderB;
      return (a.createdAt || '').localeCompare(b.createdAt || '');
    });

    const groupMap = new Map(sortedGroups.map(g => [g.id, { ...g, children: [] }]));
    const rootGroups = [];

    for (const group of groupMap.values()) {
      if (group.parentId && groupMap.has(group.parentId)) {
        groupMap.get(group.parentId).children.push(group);
      } else {
        rootGroups.push(group);
      }
    }

    for (const group of groupMap.values()) {
      group.children.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    }
    rootGroups.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

    // Calculate card counts in memory
    const cardCounts = {};
    const dueCounts = {};

    for (const group of groups) {
      const subIds = getSubgroupIdsSync(group.id, groups);
      subIds.add(group.id);
      const groupCards = cards.filter(c => subIds.has(c.groupId));
      const groupReviewItems = groupCards.flatMap(c => getReviewItemsForCard(c));
      const groupQueue = getDailyReviewQueue(groupReviewItems, settings, reviewLogs, todayStr);
      cardCounts[group.id] = groupCards.reduce((sum, c) => sum + getCardCount(c), 0);
      dueCounts[group.id] = groupQueue.totalDailyCount;
    }

    const activeGroup = groups.find(g => g.id === this.selectedGroupId);
    const subgroupIds = activeGroup ? getSubgroupIdsSync(activeGroup.id, groups) : new Set();
    const allRelevantGroupIds = new Set(activeGroup ? [activeGroup.id, ...subgroupIds] : []);
    const subtreeCards = cards.filter(c => allRelevantGroupIds.has(c.groupId));

    this._currentContext = {
      activeGroup,
      subtreeCards,
      groupMap,
      groups,
      cardCounts,
      dueCounts
    };

    const totalReviewCards = subtreeCards.reduce((sum, c) => sum + getCardCount(c), 0);
    const countBadgeText = totalReviewCards > subtreeCards.length
      ? `${subtreeCards.length} flashcards (${totalReviewCards} review items)`
      : `${subtreeCards.length} ${subtreeCards.length === 1 ? 'card' : 'cards'}`;

    const groupsWithChildren = groups.filter(g => groups.some(child => child.parentId === g.id));
    const allExpanded = groupsWithChildren.length > 0 && groupsWithChildren.every(g => this.expandedGroupIds.has(g.id));

    this.container.innerHTML = `
      <div class="decks-stage-viewport ${this.viewMode === 'cards' ? 'is-cards-mode' : 'is-explorer-mode'}">
        <!-- Docked Left-Edge Side Tab (Appears when viewing cards to slide deck list back in) -->
        <button type="button" class="decks-side-tab" id="btn-decks-side-tab" title="Click to slide Folders & Decks list back into view">
          <span class="side-tab-icon">📁</span>
          <span class="side-tab-label">Folders &amp; Decks</span>
          <span class="side-tab-chevron">›</span>
        </button>

        <div class="decks-stage-track">
          <!-- STAGE 1: Centered Full-Width Folders & Decks Explorer -->
          <section class="decks-explorer-panel" aria-label="Folders and Decks Explorer">
            <div class="tree-sidebar tree-explorer-card ${this.statsMode === 'hidden' ? 'stats-hidden' : (this.statsMode === 'compact' ? 'stats-compact' : 'stats-full')}">
              <div class="tree-sidebar-header">
                <div>
                  <h2 class="explorer-title">Folders &amp; Decks</h2>
                  <span class="tree-header-hint">
                    Click any folder or deck to open its flashcards • Drag &amp; drop to reorganise
                  </span>
                </div>
                <div class="tree-header-actions">
                  ${groupsWithChildren.length > 0 ? `
                    <button type="button" class="btn btn-ghost btn-xs" id="btn-expand-collapse-all" title="${allExpanded ? 'Collapse all folders' : 'Expand all folders'}">
                      ${allExpanded ? '▾ Collapse All' : '▸ Expand All'}
                    </button>
                  ` : ''}
                  <button type="button" class="btn btn-ghost btn-xs btn-tree-stats-toggle" id="btn-toggle-tree-stats" title="Show/Hide Badges: Full Stats ➔ Compact ➔ Titles Only">
                    <span id="tree-stats-icon">${this.statsMode === 'hidden' ? '🙈' : (this.statsMode === 'compact' ? '📊' : '👁️')}</span>
                    <span id="tree-stats-label">${this.statsMode === 'hidden' ? 'Titles Only' : (this.statsMode === 'compact' ? 'Compact' : 'Full Stats')}</span>
                  </button>
                  <button class="btn btn-primary btn-sm" id="btn-add-root-group" title="Add New Class/Subject">
                    + Add Class
                  </button>
                </div>
              </div>

              <div class="tree-nodes-container">
                ${rootGroups.length === 0 ? `
                  <div class="empty-tree-state">
                    <p>No classes or decks yet.</p>
                    <button class="btn btn-outline btn-sm" id="btn-seed-sample">Load Sample Decks</button>
                  </div>
                ` : `
                  ${this._renderTreeNodes(rootGroups, cardCounts, dueCounts, 0)}
                  <div class="tree-root-dropzone" data-drop-root="true" title="Drag any folder here to move it to the top level (Class)">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 10 4 15 9 20"></polyline><path d="M20 4v7a4 4 0 0 1-4 4H4"></path></svg>
                    <span>Drop here to move folder to top level (Class)</span>
                  </div>
                `}
              </div>
            </div>
          </section>

          <!-- STAGE 2: Selected Deck Cards View -->
          <section class="decks-cards-panel" aria-label="Deck Cards View">
            <main class="tree-main-content">
              ${activeGroup ? this._renderActiveGroupHeader(activeGroup, cardCounts, dueCounts, groupMap) : `
                <div class="empty-selection-placeholder">
                  <h3>Select a deck or folder to view cards and start studying.</h3>
                </div>
              `}

              <!-- Cards in Selected Group -->
              <div class="cards-list-section">
                <div class="cards-list-header">
                  <div>
                    <h4>Cards in this deck (<span id="cards-filtered-count-badge">${countBadgeText}</span>)</h4>
                    ${subgroupIds.size > 0 ? `
                      <p class="cards-list-subtitle">
                        Showing cards from this folder and its nested decks.
                      </p>
                    ` : ''}
                  </div>
                  <button class="btn btn-primary btn-sm" id="btn-add-card-to-group">
                    + Add Card Here
                  </button>
                </div>

                ${subtreeCards.length > 0 ? `
                  <!-- Card Search & Filter Toolbar -->
                  <div class="cards-filter-toolbar">
                    <div class="cards-search-box">
                      <svg class="cards-search-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
                      <input type="text" class="form-input cards-search-input" id="input-cards-search" placeholder="Search cards by question, answer, or tag..." value="${escapeHtml(this.searchQuery)}" />
                    </div>

                    <div class="cards-filter-controls">
                      <select class="form-input cards-filter-select" id="select-cards-type-filter" title="Filter by Card Type">
                        <option value="all" ${this.filterType === 'all' ? 'selected' : ''}>All Types</option>
                        <option value="basic" ${this.filterType === 'basic' ? 'selected' : ''}>Basic</option>
                        <option value="reversible" ${this.filterType === 'reversible' ? 'selected' : ''}>Reversible</option>
                        <option value="cloze" ${this.filterType === 'cloze' ? 'selected' : ''}>Cloze</option>
                        <option value="image_occlusion" ${this.filterType === 'image_occlusion' ? 'selected' : ''}>Image Occlusion</option>
                        <option value="has_image" ${this.filterType === 'has_image' ? 'selected' : ''}>Has Image</option>
                      </select>

                      <select class="form-input cards-filter-select" id="select-cards-status-filter" title="Filter by Review Status">
                        <option value="all" ${this.filterStatus === 'all' ? 'selected' : ''}>All Statuses</option>
                        <option value="due" ${this.filterStatus === 'due' ? 'selected' : ''}>Due Today</option>
                        <option value="new" ${this.filterStatus === 'new' ? 'selected' : ''}>New / Unlearned</option>
                        <option value="learning" ${this.filterStatus === 'learning' ? 'selected' : ''}>In Learning</option>
                        <option value="mastered" ${this.filterStatus === 'mastered' ? 'selected' : ''}>Scheduled / Mastered</option>
                      </select>

                      <button type="button" class="btn btn-ghost btn-xs ${this._isFilterActive() ? '' : 'hidden'}" id="btn-clear-card-filters" title="Reset search and filters">
                        ✕ Reset
                      </button>
                    </div>
                  </div>
                ` : ''}

                <div id="cards-list-dynamic-body">
                  ${this._renderFilteredCardsBody()}
                </div>
              </div>
            </main>
          </section>
        </div>
      </div>
    `;

    this._attachEventListeners(groups, groupsWithChildren, allExpanded);
  }

  /**
   * Smoothly animate between the centered Folders Explorer and the Deck Cards View
   */
  async _openDeckCards(groupId) {
    const isSameGroup = this.selectedGroupId === groupId;
    this.selectedGroupId = groupId;
    this.expandedGroupIds.add(groupId);

    const viewport = this.container.querySelector('.decks-stage-viewport');
    if (isSameGroup && viewport && this.viewMode === 'explorer') {
      // Already rendered for this group: just trigger the smooth CSS slide transition
      this.viewMode = 'cards';
      viewport.classList.remove('is-explorer-mode');
      viewport.classList.add('is-cards-mode');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    // Render with explorer mode first if transitioning from explorer so the slide animation plays
    const wasExplorer = this.viewMode === 'explorer';
    if (wasExplorer) {
      this.viewMode = 'explorer';
      await this.render();
      requestAnimationFrame(() => {
        this.viewMode = 'cards';
        const vp = this.container.querySelector('.decks-stage-viewport');
        if (vp) {
          vp.classList.remove('is-explorer-mode');
          vp.classList.add('is-cards-mode');
        }
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    } else {
      this.viewMode = 'cards';
      await this.render();
    }
  }

  _returnToExplorer() {
    this.viewMode = 'explorer';
    const viewport = this.container.querySelector('.decks-stage-viewport');
    if (viewport) {
      viewport.classList.remove('is-cards-mode');
      viewport.classList.add('is-explorer-mode');
    } else {
      this.render({ viewMode: 'explorer' });
    }
  }

  _isFilterActive() {
    return Boolean(this.searchQuery.trim()) || this.filterType !== 'all' || this.filterStatus !== 'all';
  }

  _filterCards(cards) {
    const query = this.searchQuery.trim().toLowerCase();
    const typeFilter = this.filterType;
    const statusFilter = this.filterStatus;

    return cards.filter(card => {
      if (typeFilter !== 'all') {
        if (typeFilter === 'has_image') {
          const imgs = getCardImages(card);
          if (imgs.length === 0 && card.type !== 'image_occlusion') return false;
        } else if (typeFilter === 'basic') {
          if (card.type !== 'basic' && card.type !== 'image') return false;
        } else if (card.type !== typeFilter) {
          return false;
        }
      }

      if (statusFilter !== 'all') {
        const srs = card.srs || { state: 'new', interval: 0 };
        const isNew = srs.state === 'new' || (srs.interval === 0 && (srs.reps || 0) === 0);
        const isLearning = srs.state === 'learning' || srs.state === 'relearning' || (srs.interval === 0 && (srs.reps || 0) > 0);
        const dueCount = getDueCountForCard(card);

        if (statusFilter === 'due' && dueCount === 0) return false;
        if (statusFilter === 'new' && !isNew) return false;
        if (statusFilter === 'learning' && !isLearning) return false;
        if (statusFilter === 'mastered' && (isNew || isLearning || (srs.interval || 0) === 0)) return false;
      }

      if (query) {
        const frontText = (card.front || '').toLowerCase();
        const backText = (card.back || '').toLowerCase();
        const clozeText = (card.clozeText || '').toLowerCase();
        const hintText = (card.hint || '').toLowerCase();
        const tagsText = (card.tags || []).join(' ').toLowerCase();
        if (
          !frontText.includes(query) &&
          !backText.includes(query) &&
          !clozeText.includes(query) &&
          !hintText.includes(query) &&
          !tagsText.includes(query)
        ) {
          return false;
        }
      }

      return true;
    });
  }

  _renderFilteredCardsBody() {
    if (!this._currentContext) return '';
    const { activeGroup, subtreeCards, groupMap } = this._currentContext;
    const filteredCards = this._filterCards(subtreeCards);

    if (subtreeCards.length === 0) {
      return `
        <div class="empty-cards-state">
          <div class="empty-icon">📇</div>
          <p>No cards in this folder or its sub-folders yet.</p>
          <button class="btn btn-outline btn-sm" id="btn-add-card-empty">+ Add Your First Card</button>
        </div>
      `;
    }

    if (filteredCards.length === 0) {
      return `
        <div class="empty-cards-state">
          <div class="empty-icon">🔍</div>
          <p>No cards match your current search or filter.</p>
          <button class="btn btn-outline btn-sm" id="btn-reset-filters-empty">Clear Search &amp; Filters</button>
        </div>
      `;
    }

    const directCards = activeGroup ? filteredCards.filter(c => c.groupId === activeGroup.id) : [];
    const subgroupCardsMap = new Map();
    for (const card of filteredCards) {
      if (!activeGroup || card.groupId !== activeGroup.id) {
        if (!subgroupCardsMap.has(card.groupId)) {
          subgroupCardsMap.set(card.groupId, []);
        }
        subgroupCardsMap.get(card.groupId).push(card);
      }
    }

    return this._renderCardsListContent(activeGroup, filteredCards, directCards, subgroupCardsMap, groupMap);
  }

  _updateFilteredCardsInPlace() {
    if (!this._currentContext) return;
    const { subtreeCards } = this._currentContext;
    const filteredCards = this._filterCards(subtreeCards);

    const badgeEl = this.container.querySelector('#cards-filtered-count-badge');
    if (badgeEl) {
      if (this._isFilterActive()) {
        badgeEl.textContent = `Showing ${filteredCards.length} of ${subtreeCards.length} cards`;
      } else {
        const totalReviewCards = subtreeCards.reduce((sum, c) => sum + getCardCount(c), 0);
        badgeEl.textContent = totalReviewCards > subtreeCards.length
          ? `${subtreeCards.length} flashcards (${totalReviewCards} review items)`
          : `${subtreeCards.length} ${subtreeCards.length === 1 ? 'card' : 'cards'}`;
      }
    }

    const btnClear = this.container.querySelector('#btn-clear-card-filters');
    if (btnClear) {
      btnClear.classList.toggle('hidden', !this._isFilterActive());
    }

    const bodyEl = this.container.querySelector('#cards-list-dynamic-body');
    if (bodyEl) {
      bodyEl.innerHTML = this._renderFilteredCardsBody();
      this._wireCardListEvents();
    }
  }

  _renderTreeNodes(nodes, cardCounts, dueCounts, depth) {
    const isHidden = this.statsMode === 'hidden';
    const isCompact = this.statsMode === 'compact';

    return `
      <ul class="tree-ul depth-${depth}">
        ${nodes.map(node => {
          const isSelected = node.id === this.selectedGroupId;
          const isExpanded = this.expandedGroupIds.has(node.id);
          const hasChildren = node.children && node.children.length > 0;
          const totalCards = cardCounts[node.id] || 0;
          const dueCards = dueCounts[node.id] || 0;
          const iconEmoji = getGroupIcon(node, hasChildren);

          let badgesHtml = '';
          if (!isHidden) {
            if (isCompact) {
              badgesHtml = `
                <div class="tree-node-badges compact">
                  <span class="badge ${dueCards > 0 ? 'badge-due' : 'badge-neutral'}" title="${dueCards} due today, ${totalCards} total cards">
                    ${dueCards > 0 ? `${dueCards}/` : ''}${totalCards}
                  </span>
                </div>
              `;
            } else {
              badgesHtml = `
                <div class="tree-node-badges">
                  ${dueCards > 0 ? `<span class="badge badge-due">${dueCards} due</span>` : ''}
                  <span class="badge badge-neutral">${totalCards} ${totalCards === 1 ? 'card' : 'cards'}</span>
                </div>
              `;
            }
          }

          const typeLabel = getGroupLevelLabel(node.type).toUpperCase();

          return `
            <li class="tree-node-item" data-group-id="${node.id}">
              <div class="tree-node-row ${isSelected ? 'selected' : ''}"
                   draggable="true"
                   data-drag-id="${node.id}">
                <span class="tree-drag-handle" title="Drag to reorganise folder" aria-label="Drag handle">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor">
                    <circle cx="9" cy="6" r="2.2"></circle>
                    <circle cx="15" cy="6" r="2.2"></circle>
                    <circle cx="9" cy="12" r="2.2"></circle>
                    <circle cx="15" cy="12" r="2.2"></circle>
                    <circle cx="9" cy="18" r="2.2"></circle>
                    <circle cx="15" cy="18" r="2.2"></circle>
                  </svg>
                </span>
                <button type="button" class="tree-expand-btn ${hasChildren ? '' : 'invisible'}" data-toggle-id="${node.id}" title="${isExpanded ? 'Collapse subfolders' : 'Expand subfolders'}">
                  ${isExpanded ? '▼' : '▶'}
                </button>

                <div class="tree-node-title" data-select-id="${node.id}">
                  <span class="tree-node-icon">${iconEmoji}</span>
                  <span class="tree-type-pill pill-${node.type || 'custom'}">${typeLabel}</span>
                  <span class="tree-node-name">${escapeHtml(node.name)}</span>
                </div>

                <div class="tree-node-right" data-select-id="${node.id}">
                  ${badgesHtml}
                  <span class="tree-open-deck-cta">View Cards &rarr;</span>
                </div>
              </div>

              ${hasChildren && isExpanded ? this._renderTreeNodes(node.children, cardCounts, dueCounts, depth + 1) : ''}
            </li>
          `;
        }).join('')}
      </ul>
    `;
  }

  _renderActiveGroupHeader(group, cardCounts, dueCounts, groupMap) {
    const totalCards = cardCounts[group.id] || 0;
    const dueCards = dueCounts[group.id] || 0;
    const ancestors = getGroupAncestors(group.id, groupMap);

    return `
      <div class="group-detail-header">
        <div class="group-detail-meta">
          <div class="deck-nav-top-row">
            <button type="button" class="btn btn-secondary btn-xs btn-back-to-explorer" id="btn-back-to-explorer" title="Slide Folders & Decks list back into view">
              &larr; All Folders &amp; Decks
            </button>

            ${ancestors.length > 1 ? `
              <nav class="deck-breadcrumbs" aria-label="Breadcrumb">
                <span class="breadcrumb-sep">/</span>
                ${ancestors.map((anc, idx) => {
                  const isLast = idx === ancestors.length - 1;
                  if (isLast) {
                    return `<span class="breadcrumb-current">${escapeHtml(anc.name)}</span>`;
                  }
                  return `
                    <button type="button" class="breadcrumb-link" data-select-id="${anc.id}" title="Switch to ${escapeHtml(anc.name)}">
                      ${escapeHtml(anc.name)}
                    </button>
                    <span class="breadcrumb-sep">›</span>
                  `;
                }).join('')}
              </nav>
            ` : ''}
          </div>

          <div style="display: flex; align-items: center; gap: 0.5rem; margin-top: 0.35rem;">
            <span class="group-tag-type">${getGroupLevelLabel(group.type).toUpperCase()}</span>
          </div>
          <h2 class="group-title">${escapeHtml(group.name)}</h2>
          <div class="group-counts">
            <span><strong>${totalCards}</strong> total cards (including sub-folders)</span>
            <span>•</span>
            <span class="${dueCards > 0 ? 'text-due' : 'text-neutral'}"><strong>${dueCards}</strong> due for daily review</span>
          </div>
        </div>

        <div class="group-action-buttons">
          <button class="btn btn-primary" id="btn-study-group-daily" ${dueCards === 0 ? 'disabled' : ''}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
            Daily Review (${dueCards})
          </button>
          <button class="btn btn-outline" id="btn-study-group-endless" ${totalCards === 0 ? 'disabled' : ''}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18.178 8c5.096 0 5.096 8 0 8-5.095 0-7.133-8-12.739-8-4.585 0-4.585 8 0 8 5.606 0 7.644-8 12.739-8z"></path></svg>
            Endless Practice
          </button>

          <div class="dropdown-wrapper">
            <button class="btn btn-secondary btn-icon" id="btn-group-more" title="More Options">⚙️</button>
            <div class="dropdown-menu" id="group-more-menu">
              <button class="dropdown-item" id="btn-add-subgroup">+ Add Sub-folder (${this._getNextLevelName(group.type)})</button>
              <button class="dropdown-item" id="btn-export-group">📤 Export Deck (JSON)</button>
              <button class="dropdown-item" id="btn-edit-group">✏️ Rename / Edit</button>
              <div class="dropdown-divider"></div>
              <button class="dropdown-item text-warning" id="btn-reset-group-progress">🔄 Reset Review Data</button>
              <button class="dropdown-item text-danger" id="btn-delete-group">🗑️ Delete Deck / Folder</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  _getNextLevelName(type) {
    if (type === 'class') return 'Unit';
    if (type === 'unit') return 'Lesson';
    if (type === 'lesson') return 'Concept';
    return 'Sub-deck';
  }

  _renderAttachmentTile(img) {
    const isFront = img.side === 'front';
    const sideLabel = isFront ? 'Question' : 'Answer';
    return `
      <div class="card-attachment-tile card-attachment-thumb-tile" data-img-url="${escapeHtml(img.url)}" title="Click to zoom full image (${sideLabel})">
        <img src="${escapeHtml(img.url)}" alt="${escapeHtml(img.name || 'Image')}" class="attachment-tile-thumb" loading="lazy" />
        <span class="attachment-tile-name">${escapeHtml(img.name || 'Image')}</span>
        <span class="attachment-tile-side ${img.side}">${sideLabel}</span>
        <span class="attachment-tile-zoom-btn">🔍</span>
      </div>
    `;
  }

  _renderCardItem(card) {
    const totalCount = getCardCount(card);
    const srs = card.srs || { state: 'new', interval: 0 };
    const isNew = srs.state === 'new' || srs.interval === 0;
    const isDue = isCardDue(card);
    const intervalDisplay = formatInterval(srs.interval || 0, srs.state || 'new');

    let badgeText = '';
    let badgeClass = 'badge-neutral';

    if (totalCount > 1) {
      const dueCount = getDueCountForCard(card);
      badgeText = dueCount > 0 ? `${dueCount} of ${totalCount} Due` : `${totalCount} cards`;
      badgeClass = dueCount > 0 ? 'badge-due' : 'badge-neutral';
    } else if (isNew) {
      badgeText = 'New Card';
      badgeClass = 'badge-new';
    } else if (isDue) {
      badgeText = 'Due Today';
      badgeClass = 'badge-due';
    } else {
      badgeText = `Interval: ${intervalDisplay}`;
      badgeClass = 'badge-neutral';
    }

    const frontClean = cleanCardText(card.front);
    const backClean = cleanCardText(card.back);
    const images = getCardImages(card);
    const frontImages = images.filter(img => img.side === 'front');
    const backImages = images.filter(img => img.side !== 'front');

    let previewContent = '';
    if (card.type === 'cloze') {
      const clozeFormatted = formatClozePreviewHtml(card.clozeText || card.front);
      previewContent = `<div class="card-item-front"><div class="card-text-line cloze-preview-line">${clozeFormatted}</div>${images.length > 0 ? `<div class="card-attachments-row">${images.map(img => this._renderAttachmentTile(img)).join('')}</div>` : ''}</div>${backClean ? `<div class="card-item-back"><div class="card-text-line">${escapeHtml(backClean)}</div></div>` : ''}`;
    } else if (card.type === 'image_occlusion') {
      previewContent = `<div class="card-item-front"><div class="card-text-line">${escapeHtml(frontClean || 'Identify Diagram Labels')}</div><div class="occ-preview-thumbnail" style="margin-top: 6px; display: flex; align-items: center; gap: 0.6rem;"><img src="${escapeHtml(card.imageUrl)}" alt="Diagram" style="max-height: 68px; max-width: 110px; border-radius: 6px; object-fit: cover; cursor: zoom-in; border: 1px solid var(--border-color);" class="preview-clickable-img" data-img-url="${escapeHtml(card.imageUrl)}"/><span class="occ-box-count" style="font-size: 0.78rem; color: var(--text-muted); font-weight: 500;">${(card.imageOcclusions || []).length} masked labels (${totalCount} review cards)</span></div></div>`;
    } else {
      previewContent = `<div class="card-item-front">${frontClean ? `<div class="card-text-line">${escapeHtml(frontClean)}</div>` : ''}${frontImages.length > 0 ? `<div class="card-attachments-row">${frontImages.map(img => this._renderAttachmentTile(img)).join('')}</div>` : ''}</div><div class="card-item-back">${backClean ? `<div class="card-text-line">${escapeHtml(backClean)}</div>` : ''}${backImages.length > 0 ? `<div class="card-attachments-row">${backImages.map(img => this._renderAttachmentTile(img)).join('')}</div>` : ''}${(!backClean && backImages.length === 0) ? `<em style="color:var(--text-muted); font-size:0.82rem;">[No text answer]</em>` : ''}</div>`;
    }

    const displayTypeLabel = card.type === 'image' ? 'BASIC + IMAGE' : (card.type || 'basic').replace('_', ' ').toUpperCase();

    return `
      <div class="card-item-box" data-card-id="${card.id}">
        <div class="card-item-top">
          <span class="badge badge-card-type">${displayTypeLabel}</span>
          <span class="badge ${badgeClass}">${badgeText}</span>
        </div>
        <div class="card-item-body">${previewContent}</div>
        <div class="card-item-actions">
          <button class="btn btn-ghost btn-xs btn-reset-card" data-card-id="${card.id}" title="Reset review data to new">🔄 Reset</button>
          <button class="btn btn-ghost btn-xs btn-edit-card" data-card-id="${card.id}">✏️ Edit</button>
          <button class="btn btn-ghost btn-xs text-danger btn-delete-card" data-card-id="${card.id}">Delete</button>
        </div>
      </div>
    `;
  }

  /**
   * Estimate relative vertical height of a card so the 3 masonry columns stay balanced
   * and multiple compact cards naturally stack alongside a taller card in another column.
   */
  _estimateCardHeight(card) {
    const frontText = cleanCardText(card.type === 'cloze' ? (card.clozeText || card.front) : card.front);
    const backText = cleanCardText(card.back);
    const frontLines = Math.max(1, Math.ceil(frontText.length / 38) + (frontText.match(/\n/g) || []).length);
    const backLines = backText ? Math.ceil(backText.length / 42) + (backText.match(/\n/g) || []).length : 0;
    const hasImages = card.type === 'image_occlusion' || getCardImages(card).length > 0;
    return 85 + (frontLines * 20) + (backLines * 18) + (hasImages ? 75 : 0);
  }

  /**
   * Render cards into 3 independent vertical Masonry columns (no row-height coupling across columns)
   */
  _renderMasonryGrid(cards) {
    const numCols = 3;
    const cols = Array.from({ length: numCols }, () => []);
    const colHeights = new Array(numCols).fill(0);

    for (const card of cards) {
      // Pick the shortest column so compact cards stack alongside any tall card
      let shortestCol = 0;
      for (let i = 1; i < numCols; i++) {
        if (colHeights[i] < colHeights[shortestCol]) {
          shortestCol = i;
        }
      }
      cols[shortestCol].push(this._renderCardItem(card));
      colHeights[shortestCol] += this._estimateCardHeight(card);
    }

    return `
      <div class="cards-grid cards-masonry-grid">
        ${cols.map((colCards, idx) => `
          <div class="cards-masonry-col" data-col-index="${idx}">
            ${colCards.join('')}
          </div>
        `).join('')}
      </div>
    `;
  }

  _renderCardsListContent(activeGroup, subtreeCards, directCards, subgroupCardsMap, groupMap) {
    if (subgroupCardsMap.size === 0) {
      return this._renderMasonryGrid(directCards);
    }

    let html = '<div class="cards-group-blocks">';

    if (directCards.length > 0) {
      const directReviewCount = directCards.reduce((sum, c) => sum + getCardCount(c), 0);
      const directCountLabel = directReviewCount > directCards.length
        ? `${directCards.length} flashcards (${directReviewCount} review items)`
        : `${directCards.length} ${directCards.length === 1 ? 'card' : 'cards'}`;

      html += `
        <div class="cards-group-block">
          <div class="cards-subgroup-header">
            <div class="cards-subgroup-title">
              <span class="tree-type-pill pill-${activeGroup ? (activeGroup.type || 'custom') : 'custom'}">${activeGroup ? getGroupLevelLabel(activeGroup.type).toUpperCase() : 'FOLDER'}</span>
              <strong>Direct cards in ${escapeHtml(activeGroup ? activeGroup.name : 'this folder')}</strong>
            </div>
            <div class="cards-subgroup-actions">
              <span class="badge badge-neutral">${directCountLabel}</span>
            </div>
          </div>
          ${this._renderMasonryGrid(directCards)}
        </div>
      `;
    }

    for (const [subgroupId, subCards] of subgroupCardsMap.entries()) {
      const subgroup = groupMap.get(subgroupId);
      const breadcrumbs = this._getSubgroupBreadcrumbs(subgroupId, activeGroup ? activeGroup.id : null, groupMap);
      const subReviewCount = subCards.reduce((sum, c) => sum + getCardCount(c), 0);
      const subCountLabel = subReviewCount > subCards.length
        ? `${subCards.length} flashcards (${subReviewCount} review items)`
        : `${subCards.length} ${subCards.length === 1 ? 'card' : 'cards'}`;

      html += `
        <div class="cards-group-block">
          <div class="cards-subgroup-header">
            <div class="cards-subgroup-title">
              <span class="tree-type-pill pill-${subgroup ? (subgroup.type || 'custom') : 'custom'}">${subgroup ? getGroupLevelLabel(subgroup.type).toUpperCase() : 'DECK'}</span>
              <strong>${escapeHtml(breadcrumbs)}</strong>
            </div>
            <div class="cards-subgroup-actions">
              <span class="badge badge-neutral">${subCountLabel}</span>
              <button type="button" class="btn btn-ghost btn-xs btn-open-subgroup" data-group-id="${subgroupId}" title="Open this folder">
                Open Folder &rarr;
              </button>
            </div>
          </div>
          ${this._renderMasonryGrid(subCards)}
        </div>
      `;
    }

    html += '</div>';
    return html;
  }

  _getSubgroupBreadcrumbs(subgroupId, rootGroupId, groupMap) {
    const ancestors = getGroupAncestors(subgroupId, groupMap, rootGroupId);
    return ancestors.length > 0 ? ancestors.map(a => a.name).join(' › ') : (groupMap.get(subgroupId)?.name || 'Subfolder');
  }

  _wireCardListEvents() {
    this.container.querySelectorAll('.card-attachment-tile, .preview-clickable-img').forEach(el => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const url = el.dataset.imgUrl;
        const name = el.querySelector('.attachment-tile-name')?.textContent || 'Attached Image';
        if (url) {
          openImageLightbox(url, name);
        }
      });
    });

    const btnAddCardEmpty = this.container.querySelector('#btn-add-card-empty');
    if (btnAddCardEmpty) {
      btnAddCardEmpty.addEventListener('click', () => {
        window.dispatchEvent(new CustomEvent('open-card-editor', {
          detail: { defaultGroupId: this.selectedGroupId }
        }));
      });
    }

    const btnResetFiltersEmpty = this.container.querySelector('#btn-reset-filters-empty');
    if (btnResetFiltersEmpty) {
      btnResetFiltersEmpty.addEventListener('click', () => {
        this.searchQuery = '';
        this.filterType = 'all';
        this.filterStatus = 'all';
        const searchInput = this.container.querySelector('#input-cards-search');
        const typeSelect = this.container.querySelector('#select-cards-type-filter');
        const statusSelect = this.container.querySelector('#select-cards-status-filter');
        if (searchInput) searchInput.value = '';
        if (typeSelect) typeSelect.value = 'all';
        if (statusSelect) statusSelect.value = 'all';
        this._updateFilteredCardsInPlace();
      });
    }

    this.container.querySelectorAll('.btn-open-subgroup').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._openDeckCards(btn.dataset.groupId);
      });
    });

    this.container.querySelectorAll('.btn-reset-card').forEach(btn => {
      btn.addEventListener('click', async () => {
        const confirmed = await confirmDialog({
          title: 'Reset Card Progress',
          message: 'Reset review progress for this card back to New?',
          confirmText: 'Reset Card'
        });
        if (confirmed) {
          await storage.resetCardReviewData(btn.dataset.cardId);
          showToast('Card progress reset to New', 'info');
          window.dispatchEvent(new CustomEvent('groups-updated'));
          this.render();
        }
      });
    });

    this.container.querySelectorAll('.btn-edit-card').forEach(btn => {
      btn.addEventListener('click', async () => {
        const card = await storage.getCard(btn.dataset.cardId);
        if (card) {
          window.dispatchEvent(new CustomEvent('open-card-editor', { detail: { card } }));
        }
      });
    });

    this.container.querySelectorAll('.btn-delete-card').forEach(btn => {
      btn.addEventListener('click', async () => {
        const confirmed = await confirmDialog({
          title: 'Delete Flashcard',
          message: 'Are you sure you want to permanently delete this flashcard?',
          confirmText: 'Delete Card',
          danger: true
        });
        if (confirmed) {
          await storage.deleteCard(btn.dataset.cardId);
          showToast('Flashcard deleted', 'info');
          this.render();
        }
      });
    });
  }

  _attachEventListeners(groups, groupsWithChildren = [], allExpanded = false) {
    // Side Tab & Back Button: return to centered Folders & Decks Explorer
    const btnSideTab = this.container.querySelector('#btn-decks-side-tab');
    if (btnSideTab) {
      btnSideTab.addEventListener('click', () => this._returnToExplorer());
    }

    const btnBackExplorer = this.container.querySelector('#btn-back-to-explorer');
    if (btnBackExplorer) {
      btnBackExplorer.addEventListener('click', () => this._returnToExplorer());
    }

    // Expand All / Collapse All toggle in Explorer
    const btnExpandCollapseAll = this.container.querySelector('#btn-expand-collapse-all');
    if (btnExpandCollapseAll) {
      btnExpandCollapseAll.addEventListener('click', () => {
        if (allExpanded) {
          this.expandedGroupIds.clear();
        } else {
          groupsWithChildren.forEach(g => this.expandedGroupIds.add(g.id));
        }
        this.render();
      });
    }

    // Stats Badges Show/Hide Toggle
    const btnStatsToggle = this.container.querySelector('#btn-toggle-tree-stats');
    if (btnStatsToggle) {
      btnStatsToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.statsMode === 'full') {
          this.statsMode = 'compact';
        } else if (this.statsMode === 'compact') {
          this.statsMode = 'hidden';
        } else {
          this.statsMode = 'full';
        }
        localStorage.setItem('studyCards_treeStatsMode', this.statsMode);
        this.render();
      });
    }

    // Tree node expand/collapse chevron
    this.container.querySelectorAll('[data-toggle-id]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.dataset.toggleId;
        if (this.expandedGroupIds.has(id)) {
          this.expandedGroupIds.delete(id);
        } else {
          this.expandedGroupIds.add(id);
        }
        this.render();
      });
    });

    // Clicking a deck/folder name, "View Cards ->", or a breadcrumb opens Cards View for that deck
    this.container.querySelectorAll('[data-select-id]').forEach(el => {
      el.addEventListener('click', () => {
        const id = el.dataset.selectId;
        this._openDeckCards(id);
      });
    });

    // Drag and drop to reorganise folders and decks
    this._attachDragAndDrop(groups);

    // Add root class
    const btnAddRoot = this.container.querySelector('#btn-add-root-group');
    if (btnAddRoot) {
      btnAddRoot.addEventListener('click', () => {
        window.dispatchEvent(new CustomEvent('open-group-modal', { detail: { parentId: null } }));
      });
    }

    // Seed sample button
    const btnSeedSample = this.container.querySelector('#btn-seed-sample');
    if (btnSeedSample) {
      btnSeedSample.addEventListener('click', async () => {
        await storage.seedInitialData();
        this.render();
      });
    }

    // Add card to active group
    const btnAddCard = this.container.querySelector('#btn-add-card-to-group');
    if (btnAddCard) {
      btnAddCard.addEventListener('click', () => {
        window.dispatchEvent(new CustomEvent('open-card-editor', {
          detail: { defaultGroupId: this.selectedGroupId }
        }));
      });
    }

    // Search & filter controls
    const searchInput = this.container.querySelector('#input-cards-search');
    const typeSelect = this.container.querySelector('#select-cards-type-filter');
    const statusSelect = this.container.querySelector('#select-cards-status-filter');
    const btnClearFilters = this.container.querySelector('#btn-clear-card-filters');

    if (searchInput) {
      searchInput.addEventListener('input', () => {
        this.searchQuery = searchInput.value;
        this._updateFilteredCardsInPlace();
      });
    }

    if (typeSelect) {
      typeSelect.addEventListener('change', () => {
        this.filterType = typeSelect.value;
        this._updateFilteredCardsInPlace();
      });
    }

    if (statusSelect) {
      statusSelect.addEventListener('change', () => {
        this.filterStatus = statusSelect.value;
        this._updateFilteredCardsInPlace();
      });
    }

    if (btnClearFilters) {
      btnClearFilters.addEventListener('click', () => {
        this.searchQuery = '';
        this.filterType = 'all';
        this.filterStatus = 'all';
        if (searchInput) searchInput.value = '';
        if (typeSelect) typeSelect.value = 'all';
        if (statusSelect) statusSelect.value = 'all';
        this._updateFilteredCardsInPlace();
      });
    }

    this._wireCardListEvents();

    // Group study actions
    const btnStudyDaily = this.container.querySelector('#btn-study-group-daily');
    if (btnStudyDaily) {
      btnStudyDaily.addEventListener('click', () => {
        this.navigateTo('study', { mode: 'daily', groupId: this.selectedGroupId, includeSubgroups: true });
      });
    }

    const btnStudyEndless = this.container.querySelector('#btn-study-group-endless');
    if (btnStudyEndless) {
      btnStudyEndless.addEventListener('click', () => {
        this.navigateTo('study', { mode: 'endless', groupId: this.selectedGroupId, includeSubgroups: true });
      });
    }

    // More dropdown toggle
    const btnMore = this.container.querySelector('#btn-group-more');
    const menuMore = this.container.querySelector('#group-more-menu');
    if (btnMore && menuMore) {
      btnMore.addEventListener('click', (e) => {
        e.stopPropagation();
        const isShowing = menuMore.classList.toggle('show');
        if (isShowing) {
          const closeDropdown = (evt) => {
            if (!menuMore.contains(evt.target) && evt.target !== btnMore) {
              menuMore.classList.remove('show');
              document.removeEventListener('click', closeDropdown);
            }
          };
          setTimeout(() => document.addEventListener('click', closeDropdown), 0);
        }
      });
    }

    const btnAddSubgroup = this.container.querySelector('#btn-add-subgroup');
    if (btnAddSubgroup) {
      btnAddSubgroup.addEventListener('click', () => {
        menuMore?.classList.remove('show');
        window.dispatchEvent(new CustomEvent('open-group-modal', { detail: { parentId: this.selectedGroupId } }));
      });
    }

    const btnExportGroup = this.container.querySelector('#btn-export-group');
    if (btnExportGroup) {
      btnExportGroup.addEventListener('click', () => {
        menuMore?.classList.remove('show');
        window.dispatchEvent(new CustomEvent('export-group-request', { detail: { groupId: this.selectedGroupId } }));
      });
    }

    const btnEditGroup = this.container.querySelector('#btn-edit-group');
    if (btnEditGroup) {
      btnEditGroup.addEventListener('click', () => {
        menuMore?.classList.remove('show');
        window.dispatchEvent(new CustomEvent('edit-group-modal', { detail: { groupId: this.selectedGroupId } }));
      });
    }

    const btnResetGroupProgress = this.container.querySelector('#btn-reset-group-progress');
    if (btnResetGroupProgress) {
      btnResetGroupProgress.addEventListener('click', async () => {
        menuMore?.classList.remove('show');
        const activeGroup = groups.find(g => g.id === this.selectedGroupId);
        const groupName = activeGroup ? activeGroup.name : 'this folder';
        const confirmed = await confirmDialog({
          title: 'Reset Review Progress',
          message: `Reset review progress for "${groupName}" and all its nested decks? All cards will return to the review queue as new cards.`,
          confirmText: 'Reset Progress'
        });
        if (confirmed) {
          const count = await storage.resetReviewData(this.selectedGroupId, true);
          showToast(`Reset review progress for ${count} cards`, 'info');
          window.dispatchEvent(new CustomEvent('groups-updated'));
          this.render();
        }
      });
    }

    const btnDeleteGroup = this.container.querySelector('#btn-delete-group');
    if (btnDeleteGroup) {
      btnDeleteGroup.addEventListener('click', () => {
        menuMore?.classList.remove('show');
        window.dispatchEvent(new CustomEvent('delete-group-request', { detail: { groupId: this.selectedGroupId } }));
      });
    }
  }

  _attachDragAndDrop(groups) {
    const sidebar = this.container.querySelector('.tree-sidebar');
    const rows = this.container.querySelectorAll('.tree-node-row[draggable="true"]');
    const rootDropzone = this.container.querySelector('.tree-root-dropzone');

    const clearDragIndicators = () => {
      this.container.querySelectorAll('.drag-over-before, .drag-over-after, .drag-over-inside, .drag-over-root').forEach(el => {
        el.classList.remove('drag-over-before', 'drag-over-after', 'drag-over-inside', 'drag-over-root');
      });
    };

    const getDescendantIds = (groupId) => {
      const descendants = getSubgroupIdsSync(groupId, groups);
      descendants.add(groupId);
      return descendants;
    };

    rows.forEach(row => {
      row.addEventListener('dragstart', (e) => {
        const id = row.dataset.dragId;
        this.draggedGroupId = id;
        this.descendantsOfDragged = getDescendantIds(id);
        e.dataTransfer.setData('text/plain', id);
        e.dataTransfer.effectAllowed = 'move';
        row.classList.add('is-dragging');
        if (sidebar) sidebar.classList.add('is-drag-in-progress');
      });

      row.addEventListener('dragend', () => {
        row.classList.remove('is-dragging');
        clearDragIndicators();
        this.draggedGroupId = null;
        this.descendantsOfDragged = null;
        if (this.dragHoverExpandTimer) {
          clearTimeout(this.dragHoverExpandTimer);
          this.dragHoverExpandTimer = null;
        }
        if (sidebar) sidebar.classList.remove('is-drag-in-progress');
      });

      row.addEventListener('dragover', (e) => {
        if (!this.draggedGroupId) return;
        const targetId = row.dataset.dragId;
        if (!targetId || this.descendantsOfDragged?.has(targetId)) {
          e.dataTransfer.dropEffect = 'none';
          return;
        }

        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';

        const rect = row.getBoundingClientRect();
        const relY = (e.clientY - rect.top) / rect.height;

        let pos = 'inside';
        if (relY < 0.28) {
          pos = 'before';
        } else if (relY > 0.72) {
          pos = 'after';
        }

        const currentPosClass = `drag-over-${pos}`;
        if (!row.classList.contains(currentPosClass)) {
          clearDragIndicators();
          row.classList.add(currentPosClass);

          if (this.dragHoverExpandTimer) {
            clearTimeout(this.dragHoverExpandTimer);
            this.dragHoverExpandTimer = null;
          }
          if (pos === 'inside' && !this.expandedGroupIds.has(targetId)) {
            this.dragHoverExpandTimer = setTimeout(() => {
              this.expandedGroupIds.add(targetId);
              this.render();
            }, 550);
          }
        }
      });

      row.addEventListener('dragleave', (e) => {
        if (!row.contains(e.relatedTarget)) {
          row.classList.remove('drag-over-before', 'drag-over-after', 'drag-over-inside');
          if (this.dragHoverExpandTimer) {
            clearTimeout(this.dragHoverExpandTimer);
            this.dragHoverExpandTimer = null;
          }
        }
      });

      row.addEventListener('drop', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const draggedId = this.draggedGroupId || e.dataTransfer.getData('text/plain');
        const targetId = row.dataset.dragId;
        if (!draggedId || !targetId || this.descendantsOfDragged?.has(targetId)) {
          clearDragIndicators();
          return;
        }

        const rect = row.getBoundingClientRect();
        const relY = (e.clientY - rect.top) / rect.height;

        let pos = 'inside';
        if (relY < 0.28) {
          pos = 'before';
        } else if (relY > 0.72) {
          pos = 'after';
        }

        clearDragIndicators();
        await this._handleGroupDrop(draggedId, targetId, pos);
      });
    });

    if (rootDropzone) {
      rootDropzone.addEventListener('dragover', (e) => {
        if (!this.draggedGroupId) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        clearDragIndicators();
        rootDropzone.classList.add('drag-over-root');
      });

      rootDropzone.addEventListener('dragleave', (e) => {
        if (!rootDropzone.contains(e.relatedTarget)) {
          rootDropzone.classList.remove('drag-over-root');
        }
      });

      rootDropzone.addEventListener('drop', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        clearDragIndicators();
        const draggedId = this.draggedGroupId || e.dataTransfer.getData('text/plain');
        if (!draggedId) return;
        await this._handleGroupDrop(draggedId, null, 'root');
      });
    }
  }

  async _handleGroupDrop(draggedId, targetId, position) {
    if (!draggedId) return;
    const allGroups = await storage.getGroups();
    const draggedGroup = allGroups.find(g => g.id === draggedId);
    if (!draggedGroup) return;

    const targetGroup = targetId ? allGroups.find(g => g.id === targetId) : null;

    const groupsByParent = new Map();
    for (const g of allGroups) {
      const pid = g.parentId || '__root__';
      if (!groupsByParent.has(pid)) groupsByParent.set(pid, []);
      groupsByParent.get(pid).push(g);
    }

    for (const list of groupsByParent.values()) {
      list.sort((a, b) => {
        const oa = typeof a.order === 'number' ? a.order : 0;
        const ob = typeof b.order === 'number' ? b.order : 0;
        if (oa !== ob) return oa - ob;
        return (a.createdAt || '').localeCompare(b.createdAt || '');
      });
      list.forEach((item, idx) => {
        item.order = idx;
      });
    }

    const modified = new Set();

    if (position === 'root' || (!targetGroup && position === 'root')) {
      const oldParentKey = draggedGroup.parentId || '__root__';
      const oldSiblings = (groupsByParent.get(oldParentKey) || []).filter(g => g.id !== draggedGroup.id);
      oldSiblings.forEach((g, idx) => {
        g.order = idx;
        modified.add(g);
      });

      draggedGroup.parentId = null;
      if (draggedGroup.type !== 'class') draggedGroup.type = 'class';

      const rootSiblings = (groupsByParent.get('__root__') || []).filter(g => g.id !== draggedGroup.id);
      draggedGroup.order = rootSiblings.length;
      rootSiblings.push(draggedGroup);
      rootSiblings.forEach((g, idx) => {
        g.order = idx;
        modified.add(g);
      });
    } else if (position === 'inside') {
      const oldParentKey = draggedGroup.parentId || '__root__';
      const oldSiblings = (groupsByParent.get(oldParentKey) || []).filter(g => g.id !== draggedGroup.id);
      oldSiblings.forEach((g, idx) => {
        g.order = idx;
        modified.add(g);
      });

      draggedGroup.parentId = targetGroup.id;
      if (targetGroup.type === 'class' && draggedGroup.type === 'class') {
        draggedGroup.type = 'unit';
      } else if (targetGroup.type === 'unit') {
        draggedGroup.type = 'lesson';
      } else if (targetGroup.type === 'lesson') {
        draggedGroup.type = 'concept';
      }

      this.expandedGroupIds.add(targetGroup.id);

      const targetChildren = (groupsByParent.get(targetGroup.id) || []).filter(g => g.id !== draggedGroup.id);
      draggedGroup.order = targetChildren.length;
      targetChildren.push(draggedGroup);
      targetChildren.forEach((g, idx) => {
        g.order = idx;
        modified.add(g);
      });
    } else if (position === 'before' || position === 'after') {
      const oldParentKey = draggedGroup.parentId || '__root__';
      const newParentKey = targetGroup.parentId || '__root__';

      if (oldParentKey !== newParentKey) {
        const oldSiblings = (groupsByParent.get(oldParentKey) || []).filter(g => g.id !== draggedGroup.id);
        oldSiblings.forEach((g, idx) => {
          g.order = idx;
          modified.add(g);
        });
      }

      draggedGroup.parentId = targetGroup.parentId;
      if (targetGroup.parentId === null) {
        if (draggedGroup.type !== 'class') draggedGroup.type = 'class';
      } else {
        draggedGroup.type = targetGroup.type;
      }

      const siblings = (groupsByParent.get(newParentKey) || []).filter(g => g.id !== draggedGroup.id);
      const targetIdx = siblings.findIndex(g => g.id === targetGroup.id);

      const insertIdx = position === 'before' ? Math.max(0, targetIdx) : targetIdx + 1;
      siblings.splice(insertIdx, 0, draggedGroup);

      siblings.forEach((g, idx) => {
        g.order = idx;
        modified.add(g);
      });
    }

    await storage.saveGroups(Array.from(modified));

    this.selectedGroupId = draggedGroup.id;
    this.expandedGroupIds.add(draggedGroup.id);
    await this.render();
  }
}
