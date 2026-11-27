/**
 * Study View & Review Session Controller
 * Powers Anki-style Daily Spaced Repetition, Endless Practice, and Group Reviews.
 * Includes Undo Last Rating (Ctrl+Z / Z), Esc to Exit, Keyboard Shortcuts Legend, and Full Image Attachment support across all card types.
 */

import { storage } from '../storage.js';
import {
  processReview,
  getRatingPredictions,
  getDailyReviewQueue,
  getEndlessQueue,
  getDateString,
  DEFAULT_SRS_DATA,
  RATINGS
} from '../srs.js';
import { CARD_TYPES, getReviewItemsForCard, renderClozeText, getClozeNumbers } from '../models.js';
import { renderOcclusionStudyViewer } from '../occlusionCanvas.js';
import {
  escapeHtml,
  formatCardContent,
  getCardFrontImages,
  getCardBackImages,
  getSubgroupIdsSync,
  openImageLightbox,
  confirmDialog,
  showToast
} from '../utils.js';

export class StudyView {
  constructor(container, navigateTo) {
    this.container = container;
    this.navigateTo = navigateTo;
    this.session = null;
    this.keyListener = null;
  }

  async start(options = {}) {
    const { mode = 'daily', groupId = null, includeSubgroups = true, focusedGroupIds = null } = options;

    let allCards;
    let groupName = 'All Decks';

    const settings = await storage.getSettings();
    const groups = await storage.getGroups();
    const groupMap = new Map(groups.map(g => [g.id, g]));

    const rawFocus = focusedGroupIds !== null ? focusedGroupIds : (settings.focusedGroupIds || []);
    const activeFocus = Array.isArray(rawFocus) ? rawFocus.filter(id => groupMap.has(id)) : [];

    if (options.cards && options.cards.length > 0) {
      allCards = options.cards;
      groupName = options.title || 'Study Session';
    } else if (groupId) {
      allCards = await storage.getCards(groupId, includeSubgroups);
      const g = groupMap.get(groupId);
      if (g) groupName = g.name;
    } else if (activeFocus.length > 0) {
      const allowedGroupIds = new Set();
      for (const gid of activeFocus) {
        allowedGroupIds.add(gid);
        const subIds = getSubgroupIdsSync(gid, groups);
        subIds.forEach(id => allowedGroupIds.add(id));
      }
      allCards = (await storage.getCards()).filter(c => c.groupId && allowedGroupIds.has(c.groupId));

      const focusedNames = groups.filter(g => activeFocus.includes(g.id)).map(g => g.name);
      if (focusedNames.length === 1) {
        groupName = `🎯 Focus: ${focusedNames[0]}`;
      } else if (focusedNames.length > 1) {
        groupName = `🎯 Focus (${focusedNames.length} decks)`;
      }
    } else {
      // Default to All Decks when no specific focus filter is selected
      allCards = await storage.getCards();
      groupName = 'All Decks';
    }

    const allReviewItems = allCards.flatMap(c => getReviewItemsForCard(c));
    let sessionCards = [];
    let isCappedOutEndless = false;
    let earliestFutureDueDate = null;

    const reviewLogs = await storage.getReviewLogs();
    const todayStr = getDateString();

    if (options.cards && options.cards.length > 0) {
      sessionCards = allReviewItems;
    } else if (mode === 'daily') {
      const dailyQueue = getDailyReviewQueue(allReviewItems, settings, reviewLogs, todayStr);
      sessionCards = dailyQueue.sessionCards;
    } else {
      const endlessQueue = getEndlessQueue(allReviewItems, todayStr);
      sessionCards = [...endlessQueue.sessionCards].sort(() => Math.random() - 0.5);
      isCappedOutEndless = endlessQueue.isCappedOut;
      earliestFutureDueDate = endlessQueue.earliestFutureDueDate;
    }

    this.session = {
      mode,
      groupId,
      groupName,
      isCappedOutEndless,
      earliestFutureDueDate,
      cards: sessionCards,
      currentIndex: 0,
      isFlipped: false,
      isHintRevealed: false,
      isReverseQuestion: false,
      history: [], // Stack for Undo Last Rating
      stats: {
        total: sessionCards.length,
        again: 0,
        hard: 0,
        good: 0,
        easy: 0,
        startTime: Date.now()
      }
    };

    if (this.session.isCappedOutEndless) {
      document.title = 'Endless Practice | StudyCards';
    } else {
      const cleanName = (this.session.groupName || '').replace('🎯 Focus: ', '').replace(/^[^\w\s]+/, '').trim();
      const prefix = this.session.mode === 'endless' ? 'Practice' : 'Review';
      document.title = cleanName ? `${prefix}: ${cleanName} | StudyCards` : `${prefix} | StudyCards`;
    }

    this._setupCardEditorListeners();
    this._renderCurrentCard();
    this._attachKeyListeners();
  }

  destroy() {
    document.body.classList.remove('study-mode-active');
    this._cleanupCardEditorListeners();
    if (this.keyListener) {
      window.removeEventListener('keydown', this.keyListener);
      this.keyListener = null;
    }
  }

  _attachKeyListeners() {
    if (this.keyListener) {
      window.removeEventListener('keydown', this.keyListener);
      this.keyListener = null;
    }
    this.keyListener = (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if (document.querySelector('.modal-backdrop:not(.hidden), .image-lightbox-modal:not(.hidden)')) return;

      // Esc exits study session back to Dashboard
      if (e.key === 'Escape') {
        e.preventDefault();
        this.destroy();
        this.navigateTo('dashboard');
        return;
      }

      // Undo last rating shortcut (Z or Ctrl+Z / Cmd+Z)
      if (e.key.toLowerCase() === 'z' && (!e.altKey && !e.shiftKey)) {
        if (this.session && this.session.history && this.session.history.length > 0) {
          e.preventDefault();
          this._undoLastRating();
          return;
        }
      }

      if (!this.session || this.session.currentIndex >= this.session.cards.length) return;

      // Edit card mid-review shortcut (E)
      if (e.key.toLowerCase() === 'e' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        this._openCardEditorForCurrentCard();
        return;
      }

      if (e.code === 'Space' || e.code === 'Enter') {
        e.preventDefault();
        if (!this.session.isFlipped) {
          this._flipCard();
        }
      } else if (this.session.isFlipped) {
        if (e.key === '1') this._handleRating(RATINGS.AGAIN);
        else if (e.key === '2') this._handleRating(RATINGS.HARD);
        else if (e.key === '3') this._handleRating(RATINGS.GOOD);
        else if (e.key === '4') this._handleRating(RATINGS.EASY);
      }
    };
    window.addEventListener('keydown', this.keyListener);
  }

  _flipCard() {
    this.session.isFlipped = true;
    const currentCard = this.session.cards[this.session.currentIndex];

    if (currentCard.type === CARD_TYPES.IMAGE_OCCLUSION) {
      const targetIndex = this.session.targetOcclusionIndex || 0;
      const mode = currentCard.occlusionMode || 'hide_all_guess_one';

      const boxes = this.container.querySelectorAll('.card-face-front .occlusion-study-box');
      boxes.forEach((boxEl) => {
        const boxIdx = Number(boxEl.dataset.boxIndex);
        const isTarget = boxIdx === targetIndex;
        if (mode === 'hide_all_guess_all' || isTarget) {
          boxEl.classList.remove('occ-box-masked');
          boxEl.classList.add('occ-box-revealed');
          const maskContent = boxEl.querySelector('.occ-mask-content');
          if (maskContent) maskContent.remove();
        }
      });

      const headerPrompt = this.container.querySelector('.card-face-front .card-flip-prompt');
      if (headerPrompt) {
        headerPrompt.textContent = 'Rate your recall';
      }
      const typeIndicator = this.container.querySelector('.card-face-front .card-type-indicator');
      if (typeIndicator) {
        typeIndicator.textContent = 'ANSWER';
      }

      const backNotes = this.container.querySelector('.card-face-front .occlusion-extra-notes');
      if (backNotes) {
        backNotes.classList.remove('hidden');
      }
    } else {
      const cardWrapper = this.container.querySelector('.study-card-perspective');
      if (cardWrapper) {
        cardWrapper.classList.add('flipped');
      }
    }

    const actionContainer = this.container.querySelector('#study-action-bar');
    if (actionContainer) {
      actionContainer.innerHTML = this._renderFlippedActions();
      this._wireFlippedActionButtons();
    }
  }

  _renderCurrentCard() {
    if (!this.session || this.session.currentIndex >= this.session.cards.length) {
      this._renderCompletion();
      return;
    }

    document.body.classList.add('study-mode-active');

    const currentCard = this.session.cards[this.session.currentIndex];
    const currentIndex = this.session.currentIndex;
    const total = this.session.cards.length;
    const progressPercent = Math.round((currentIndex / total) * 100);
    const canUndo = this.session.history && this.session.history.length > 0;

    this.session.isFlipped = false;
    this.session.isHintRevealed = false;

    if (currentCard.type === CARD_TYPES.REVERSIBLE) {
      this.session.isReverseQuestion = currentCard.isReverse === true;
    } else {
      this.session.isReverseQuestion = false;
    }

    this.session.targetOcclusionIndex = currentCard.targetOcclusionIndex !== undefined
      ? currentCard.targetOcclusionIndex
      : 0;
    this.session.targetClozeNum = currentCard.targetClozeNum !== undefined
      ? currentCard.targetClozeNum
      : 1;

    this.container.innerHTML = `
      <div class="study-arena animate-fade-in">
        <!-- Top Session Header -->
        <header class="study-session-header">
          <div style="display: flex; align-items: center; gap: 0.45rem; flex-wrap: wrap;">
            <button class="btn btn-ghost btn-sm" id="btn-exit-study" title="Exit study session (Esc)">
              &larr; Exit
            </button>
            <button type="button" class="btn btn-outline btn-sm" id="btn-undo-rating" ${canUndo ? '' : 'disabled'} title="Undo last card rating (Hotkey: Z)">
              ↩️ Undo
            </button>
            <button type="button" class="btn btn-outline btn-sm btn-edit-current-card" id="btn-edit-current-card" title="Edit or delete this card (Hotkey: E)">
              ✏️ Edit
            </button>
          </div>

          <div class="study-session-meta">
            <span class="study-mode-pill pill-${this.session.mode}">
              ${this.session.mode === 'daily' ? 'DAILY REVIEW' : 'ENDLESS PRACTICE'}
            </span>
            <span class="study-group-name">${escapeHtml(this.session.groupName)}</span>
          </div>

          <div class="study-card-counter">
            Card <strong>${currentIndex + 1}</strong> of ${total}
          </div>
        </header>

        <!-- Session Progress Bar -->
        <div class="study-progress-track">
          <div class="study-progress-bar" style="width: ${progressPercent}%;"></div>
        </div>

        <!-- 3D Card Area -->
        <div class="study-card-stage">
          <div class="study-card-perspective ${this.session.isFlipped ? 'flipped' : ''}">
            <div class="study-card-inner">
              <!-- FRONT FACE -->
              <div class="card-face card-face-front">
                <div class="card-face-header">
                  <div style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
                    <span class="card-type-indicator">${(currentCard.type || 'basic').replace('_', ' ').toUpperCase()}</span>
                    ${currentCard.srs && currentCard.srs.consecutiveGoods === 1 ? `
                      <span class="badge badge-step-learning" title="Rated Good once. Needs 1 more Good rating in a row to graduate to tomorrow!">⭐ Step 1 of 2</span>
                    ` : ''}
                    <button type="button" class="btn-card-quick-edit" title="Edit or delete this card (Hotkey: E)">✏️ Edit</button>
                  </div>
                  <span class="card-flip-prompt">${currentCard.type === CARD_TYPES.IMAGE_OCCLUSION ? 'Click or Press <strong>Space</strong> to Reveal' : 'Click or Press <strong>Space</strong> to Flip'}</span>
                </div>

                <div class="card-face-content">
                  ${this._renderCardFrontContent(currentCard)}
                </div>

                ${currentCard.hint ? `
                  <div class="card-hint-area">
                    <button class="btn-hint-toggle" id="btn-toggle-hint">💡 Show Hint</button>
                    <div class="hint-text hidden" id="card-hint-text">${escapeHtml(currentCard.hint)}</div>
                  </div>
                ` : ''}
              </div>

              ${currentCard.type !== CARD_TYPES.IMAGE_OCCLUSION ? `
                <!-- BACK FACE (for non-occlusion cards) -->
                <div class="card-face card-face-back">
                  <div class="card-face-header">
                    <div style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
                      <span class="card-type-indicator">ANSWER</span>
                      ${currentCard.srs && currentCard.srs.consecutiveGoods === 1 ? `
                        <span class="badge badge-step-learning" title="Needs 1 more Good rating in a row to graduate!">⭐ Step 1 of 2</span>
                      ` : ''}
                      <button type="button" class="btn-card-quick-edit" title="Edit or delete this card (Hotkey: E)">✏️ Edit</button>
                    </div>
                    <span class="card-flip-prompt">Rate your recall</span>
                  </div>

                  <div class="card-face-content">
                    ${this._renderCardBackContent(currentCard)}
                  </div>
                </div>
              ` : ''}
            </div>
          </div>
        </div>

        <!-- Bottom Controls / Rating Buttons -->
        <footer class="study-action-bar" id="study-action-bar">
          ${this.session.isFlipped ? this._renderFlippedActions() : `
            <button class="btn btn-primary btn-lg btn-flip-action" id="btn-flip-card">
              ${currentCard.type === CARD_TYPES.IMAGE_OCCLUSION ? 'Reveal Answer (Space)' : 'Show Answer (Space)'}
            </button>
          `}
        </footer>

        <!-- Subtle Keyboard Shortcuts Legend -->
        <div class="study-shortcuts-legend" aria-hidden="true">
          <span><kbd>Space</kbd> Flip</span>
          <span>•</span>
          <span><kbd>1</kbd>–<kbd>4</kbd> Rate</span>
          <span>•</span>
          <span><kbd>E</kbd> Edit</span>
          <span>•</span>
          <span><kbd>Z</kbd> Undo</span>
          <span>•</span>
          <span><kbd>Esc</kbd> Exit</span>
        </div>
      </div>
    `;

    // Wire buttons
    const btnExit = this.container.querySelector('#btn-exit-study');
    if (btnExit) {
      btnExit.addEventListener('click', () => {
        this.destroy();
        this.navigateTo('dashboard');
      });
    }

    const btnUndo = this.container.querySelector('#btn-undo-rating');
    if (btnUndo) {
      btnUndo.addEventListener('click', () => this._undoLastRating());
    }

    const btnEditHeader = this.container.querySelector('#btn-edit-current-card');
    if (btnEditHeader) {
      btnEditHeader.addEventListener('click', () => this._openCardEditorForCurrentCard());
    }

    this.container.querySelectorAll('.btn-card-quick-edit').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._openCardEditorForCurrentCard();
      });
    });

    const cardPerspective = this.container.querySelector('.study-card-perspective');
    if (cardPerspective) {
      cardPerspective.addEventListener('click', (e) => {
        if (e.target.closest('#btn-toggle-hint') || e.target.closest('.btn-card-quick-edit') || e.target.closest('.preview-zoomable')) return;
        if (!this.session.isFlipped) {
          this._flipCard();
        }
      });
    }

    const btnFlip = this.container.querySelector('#btn-flip-card');
    if (btnFlip) {
      btnFlip.addEventListener('click', () => this._flipCard());
    }

    const btnHint = this.container.querySelector('#btn-toggle-hint');
    const hintText = this.container.querySelector('#card-hint-text');
    if (btnHint && hintText) {
      btnHint.addEventListener('click', (e) => {
        e.stopPropagation();
        hintText.classList.toggle('hidden');
        btnHint.textContent = hintText.classList.contains('hidden') ? '💡 Show Hint' : '💡 Hide Hint';
      });
    }

    this.container.querySelectorAll('.preview-zoomable, .study-image-media').forEach(imgEl => {
      imgEl.addEventListener('click', (e) => {
        e.stopPropagation();
        const url = imgEl.dataset.imgUrl || imgEl.src;
        if (url) openImageLightbox(url, 'Flashcard Image');
      });
    });

    if (this.session.isFlipped) {
      this._wireFlippedActionButtons();
    }
  }

  _renderImagesBlock(images, isThumb = false) {
    if (!images || images.length === 0) return '';
    return `
      <div class="study-images-group">
        ${images.map(img => `
          <div class="study-image-wrap">
            <img src="${img.url}" alt="${escapeHtml(img.name || 'Card Image')}" class="study-image-media ${isThumb ? 'study-image-thumb' : ''} preview-zoomable" data-img-url="${img.url}" title="Click to zoom full size"/>
          </div>
        `).join('')}
      </div>
    `;
  }

  _renderCardFrontContent(card) {
    if (card.type === CARD_TYPES.CLOZE) {
      const targetClozeNum = card.targetClozeNum !== undefined ? card.targetClozeNum : (this.session.targetClozeNum || 1);
      const clozeNums = getClozeNumbers(card.clozeText || card.front);
      const totalClozes = clozeNums.length;
      const frontImgs = getCardFrontImages(card);

      const masked = renderClozeText(card.clozeText || card.front, false, targetClozeNum);
      return `
        <div class="cloze-prompt-box">
          <p class="study-text cloze-text">${masked}</p>
          ${this._renderImagesBlock(frontImgs)}
          <p class="study-hint-note" style="margin-top: 1.25rem;">
            Recall the missing term in [ ... ]
            ${(totalClozes > 1) ? `
              <span style="display: block; margin-top: 4px; font-weight: 600; color: var(--primary);">
                Testing Blank c${targetClozeNum} (${clozeNums.indexOf(targetClozeNum) + 1} of ${totalClozes})
              </span>
            ` : ''}
          </p>
        </div>
      `;
    }

    if (card.type === CARD_TYPES.IMAGE_OCCLUSION) {
      const mode = card.occlusionMode || 'hide_all_guess_one';
      const targetIndex = this.session.targetOcclusionIndex || 0;
      const totalBoxes = (card.imageOcclusions || []).length;

      let modeDescription = 'Identify the diagram label marked with ?';
      if (mode === 'hide_all_guess_all') {
        modeDescription = 'Recall all hidden areas on the diagram';
      } else if (mode === 'hide_one_guess_one') {
        modeDescription = 'Only the target label is hidden. Use surrounding labels as hints!';
      }

      return `
        <div class="occlusion-prompt-wrapper">
          <h3 class="study-heading">${escapeHtml(card.front)}</h3>
          ${renderOcclusionStudyViewer(card, false, targetIndex)}
          <p class="study-hint-note">
            ${modeDescription}
            ${(mode !== 'hide_all_guess_all' && totalBoxes > 1) ? `
              <span style="display: block; margin-top: 4px; font-weight: 600; color: var(--primary);">
                Testing Area ${targetIndex + 1} of ${totalBoxes}
              </span>
            ` : ''}
          </p>
          ${card.back ? `<p class="study-hint-note occlusion-extra-notes hidden" style="margin-top: 6px;">${escapeHtml(card.back)}</p>` : ''}
        </div>
      `;
    }

    if (card.type === CARD_TYPES.REVERSIBLE && this.session.isReverseQuestion) {
      const revFrontImgs = getCardBackImages(card);
      return `
        <div class="text-card-prompt">
          <span class="reverse-badge">Reversed Prompt</span>
          ${card.back ? `<p class="study-text">${formatCardContent(card.back)}</p>` : ''}
          ${this._renderImagesBlock(revFrontImgs)}
        </div>
      `;
    }

    const frontImgs = getCardFrontImages(card);
    return `
      <div class="text-card-prompt">
        ${card.front ? `<p class="study-text">${formatCardContent(card.front)}</p>` : ''}
        ${this._renderImagesBlock(frontImgs)}
      </div>
    `;
  }

  _renderCardBackContent(card) {
    if (card.type === CARD_TYPES.CLOZE) {
      const targetClozeNum = card.targetClozeNum !== undefined ? card.targetClozeNum : (this.session.targetClozeNum || 1);
      const revealed = renderClozeText(card.clozeText || card.front, true, targetClozeNum);
      const backImgs = getCardBackImages(card);
      return `
        <div class="cloze-answer-box">
          <p class="study-text cloze-text">${revealed}</p>
          ${this._renderImagesBlock(backImgs, true)}
          ${card.back && card.back !== '[Cloze Deletion]' ? `<div class="cloze-extra-notes">${formatCardContent(card.back)}</div>` : ''}
        </div>
      `;
    }

    if (card.type === CARD_TYPES.IMAGE_OCCLUSION) {
      const targetIndex = this.session.targetOcclusionIndex || 0;
      return `
        <div class="occlusion-answer-wrapper">
          <h3 class="study-heading">${escapeHtml(card.front)}</h3>
          ${renderOcclusionStudyViewer(card, true, targetIndex)}
          ${card.back ? `<p class="study-hint-note" style="margin-top: 6px;">${formatCardContent(card.back)}</p>` : ''}
        </div>
      `;
    }

    if (card.type === CARD_TYPES.REVERSIBLE && this.session.isReverseQuestion) {
      const revBackImgs = getCardFrontImages(card);
      return `
        <div class="text-card-answer">
          ${card.front ? `<div class="answer-text-highlight">${formatCardContent(card.front)}</div>` : ''}
          ${this._renderImagesBlock(revBackImgs, true)}
        </div>
      `;
    }

    const backImgs = getCardBackImages(card);
    return `
      <div class="text-card-answer">
        ${card.back ? `<div class="answer-text-highlight">${formatCardContent(card.back)}</div>` : ''}
        ${this._renderImagesBlock(backImgs, true)}
      </div>
    `;
  }

  _renderFlippedActions() {
    const currentCard = this.session.cards[this.session.currentIndex];
    const predictions = getRatingPredictions(currentCard.srs);

    return `
      <div class="anki-ratings-group">
        <button class="btn-srs-rating rating-again" data-rating="${RATINGS.AGAIN}">
          <span class="rating-interval">${predictions[RATINGS.AGAIN].intervalText}</span>
          <span class="rating-name">Again</span>
          <span class="rating-key">[1]</span>
        </button>

        <button class="btn-srs-rating rating-hard" data-rating="${RATINGS.HARD}">
          <span class="rating-interval">${predictions[RATINGS.HARD].intervalText}</span>
          <span class="rating-name">Hard</span>
          <span class="rating-key">[2]</span>
        </button>

        <button class="btn-srs-rating rating-good" data-rating="${RATINGS.GOOD}">
          <span class="rating-interval">${predictions[RATINGS.GOOD].intervalText}</span>
          <span class="rating-name">Good</span>
          <span class="rating-key">[3]</span>
        </button>

        <button class="btn-srs-rating rating-easy" data-rating="${RATINGS.EASY}">
          <span class="rating-interval">${predictions[RATINGS.EASY].intervalText}</span>
          <span class="rating-name">Easy</span>
          <span class="rating-key">[4]</span>
        </button>
      </div>
    `;
  }

  _wireFlippedActionButtons() {
    this.container.querySelectorAll('.btn-srs-rating').forEach(btn => {
      btn.onclick = () => {
        const rating = Number(btn.dataset.rating);
        this._handleRating(rating);
      };
    });
  }

  async _handleRating(rating) {
    const currentItem = this.session.cards[this.session.currentIndex];
    const oldSrs = { ...currentItem.srs };
    const newSrs = processReview(currentItem.srs, rating);

    const parentId = currentItem.parentCard ? currentItem.parentCard.id : currentItem.id;
    const parentCard = (await storage.getCard(parentId)) || currentItem.parentCard || currentItem;

    // Capture snapshot before mutation for Undo support
    const parentCardSnapshot = JSON.parse(JSON.stringify(parentCard));
    const itemSrsSnapshot = JSON.parse(JSON.stringify(currentItem.srs));

    currentItem.srs = newSrs;

    if (currentItem.targetBoxId) {
      parentCard.boxSrs = parentCard.boxSrs || {};
      parentCard.boxSrs[currentItem.targetBoxId] = newSrs;

      const allDueDates = Object.values(parentCard.boxSrs).map(s => s.dueDate).filter(Boolean);
      if (allDueDates.length > 0) {
        allDueDates.sort();
        parentCard.srs = {
          ...(parentCard.srs || {}),
          state: newSrs.state,
          interval: Math.max(parentCard.srs?.interval || 0, newSrs.interval),
          dueDate: allDueDates[0]
        };
      }
    } else if (currentItem.targetClozeNum !== undefined && parentCard.type === CARD_TYPES.CLOZE) {
      parentCard.clozeSrs = parentCard.clozeSrs || {};
      parentCard.clozeSrs[`c${currentItem.targetClozeNum}`] = newSrs;

      const allDueDates = Object.values(parentCard.clozeSrs).map(s => s.dueDate).filter(Boolean);
      if (allDueDates.length > 0) {
        allDueDates.sort();
        parentCard.srs = {
          ...(parentCard.srs || {}),
          state: newSrs.state,
          interval: Math.max(parentCard.srs?.interval || 0, newSrs.interval),
          dueDate: allDueDates[0]
        };
      }
    } else if (currentItem.isReverse !== undefined && parentCard.type === CARD_TYPES.REVERSIBLE) {
      const sideKey = currentItem.isReverse ? 'rev' : 'fwd';
      parentCard.reversibleSrs = parentCard.reversibleSrs || {};
      parentCard.reversibleSrs[sideKey] = newSrs;

      const fwd = parentCard.reversibleSrs.fwd || parentCard.srs || DEFAULT_SRS_DATA;
      const rev = parentCard.reversibleSrs.rev || DEFAULT_SRS_DATA;
      const allDueDates = [fwd.dueDate, rev.dueDate].filter(Boolean);
      allDueDates.sort();
      parentCard.srs = {
        ...(parentCard.srs || {}),
        state: (fwd.state === 'review' && rev.state === 'review') ? 'review' : 'learning',
        interval: Math.max(fwd.interval || 0, rev.interval || 0),
        dueDate: allDueDates[0] || newSrs.dueDate
      };
    } else {
      parentCard.srs = newSrs;
    }

    await storage.saveCard(parentCard);
    const log = await storage.logReview(parentCard.id, rating, oldSrs, newSrs, currentItem.reviewItemId || currentItem.id);

    if (rating === RATINGS.AGAIN) {
      this.session.stats.again++;
    } else if (rating === RATINGS.HARD) {
      this.session.stats.hard++;
    } else if (rating === RATINGS.GOOD) {
      this.session.stats.good++;
    } else if (rating === RATINGS.EASY) {
      this.session.stats.easy++;
    }

    const wasRequeued = newSrs.interval === 0;
    if (wasRequeued) {
      this.session.cards.push(currentItem);
    }

    this.session.history.push({
      cardIndex: this.session.currentIndex,
      rating,
      wasRequeued,
      parentCardSnapshot,
      itemSrsSnapshot,
      logId: log ? log.id : null
    });

    this.session.currentIndex++;
    this._renderCurrentCard();
  }

  async _undoLastRating() {
    if (!this.session || !this.session.history || this.session.history.length === 0) return;

    const last = this.session.history.pop();

    if (last.wasRequeued) {
      this.session.cards.pop();
    }

    if (last.rating === RATINGS.AGAIN) this.session.stats.again = Math.max(0, this.session.stats.again - 1);
    else if (last.rating === RATINGS.HARD) this.session.stats.hard = Math.max(0, this.session.stats.hard - 1);
    else if (last.rating === RATINGS.GOOD) this.session.stats.good = Math.max(0, this.session.stats.good - 1);
    else if (last.rating === RATINGS.EASY) this.session.stats.easy = Math.max(0, this.session.stats.easy - 1);

    this.session.currentIndex = last.cardIndex;
    const restoredItem = this.session.cards[last.cardIndex];
    if (restoredItem) {
      restoredItem.srs = last.itemSrsSnapshot;
    }

    await storage.undoReview(last.parentCardSnapshot, last.logId);

    this._renderCurrentCard();
    showToast('↩️ Undid last rating', 'info');
  }

  _renderCompletion() {
    document.body.classList.remove('study-mode-active');
    document.title = 'Session Complete | StudyCards';

    const canUndo = this.session && this.session.history && this.session.history.length > 0;

    // 1. Endless Capped Out (All cards scheduled for a future date)
    if (this.session && this.session.mode === 'endless' && (this.session.isCappedOutEndless || this.session.cards.length === 0)) {
      this.container.innerHTML = `
        <div class="completion-screen animate-scale-up">
          <div class="completion-card">
            <div class="completion-badge-icon">🎯</div>
            <h2 class="completion-title">All Caught Up in Endless Practice!</h2>
            <p class="completion-subtitle">
              All cards in <strong>${escapeHtml(this.session.groupName)}</strong> are already scheduled for review at a later date.
              ${this.session.earliestFutureDueDate ? `<br><span style="display:inline-block; margin-top:8px; font-weight:600; color:var(--primary);">Earliest review scheduled for: ${this.session.earliestFutureDueDate}</span>` : ''}
            </p>
            <p style="color: var(--text-muted); font-size: 0.9rem; margin-top: 0.5rem;">
              To review all these cards again right now, you can reset their review progress below.
            </p>
            <div class="completion-actions" style="margin-top: 1.5rem; display: flex; flex-wrap: wrap; gap: 0.75rem; justify-content: center;">
              <button class="btn btn-warning btn-lg" id="btn-comp-reset-progress">
                🔄 Reset Review Progress &amp; Study Again
              </button>
              <button class="btn btn-outline btn-lg" id="btn-comp-decks">
                📁 View Folders &amp; Decks
              </button>
              <button class="btn btn-ghost btn-lg" id="btn-comp-dashboard">
                Back to Dashboard
              </button>
            </div>
          </div>
        </div>
      `;

      this._wireCompletionNavigation();
      return;
    }

    // 2. Daily Completed with 0 Cards Initially Due
    if (this.session && this.session.mode === 'daily' && this.session.stats.total === 0) {
      this.container.innerHTML = `
        <div class="completion-screen animate-scale-up">
          <div class="completion-card">
            <div class="completion-badge-icon">🎉</div>
            <h2 class="completion-title">All Caught Up for Today!</h2>
            <p class="completion-subtitle">
              You've completed all your scheduled daily reviews for <strong>${escapeHtml(this.session.groupName)}</strong>.
            </p>
            <div class="completion-actions" style="margin-top: 1.5rem; display: flex; flex-wrap: wrap; gap: 0.75rem; justify-content: center;">
              <button class="btn btn-primary btn-lg" id="btn-comp-endless">
                Keep Practicing (Endless Mode)
              </button>
              <button class="btn btn-outline btn-lg" id="btn-comp-dashboard">
                Back to Dashboard
              </button>
            </div>
          </div>
        </div>
      `;

      this._wireCompletionNavigation();
      return;
    }

    // 3. Session Just Finished With Reviews
    const stats = this.session.stats;
    const durationMins = Math.max(1, Math.round((Date.now() - stats.startTime) / 60000));
    const totalAnswers = stats.again + stats.hard + stats.good + stats.easy;
    const accuracy = totalAnswers > 0
      ? Math.round(((stats.good + stats.easy) / totalAnswers) * 100)
      : 100;

    const isDaily = this.session.mode === 'daily';

    this.container.innerHTML = `
      <div class="completion-screen animate-scale-up">
        <canvas id="confetti-canvas" style="position: absolute; top: 0; left: 0; width: 100%; height: 100%; pointer-events: none; z-index: 10;"></canvas>

        <div class="completion-card">
          <div class="completion-badge-icon">🎉</div>
          <h2 class="completion-title">${isDaily ? 'Outstanding Work!' : 'Practice Session Complete!'}</h2>
          <p class="completion-subtitle">
            You've completed your <strong>${isDaily ? 'Daily Review' : 'Endless Practice'}</strong> for ${escapeHtml(this.session.groupName)}.
            ${!isDaily ? '<br><span style="font-size:0.9rem; color:var(--text-muted);">All cards reviewed have been scheduled into future dates.</span>' : ''}
          </p>

          <div class="completion-stats-grid">
            <div class="comp-stat-box">
              <span class="comp-stat-num">${stats.total}</span>
              <span class="comp-stat-label">Cards Reviewed</span>
            </div>

            <div class="comp-stat-box">
              <span class="comp-stat-num">${accuracy}%</span>
              <span class="comp-stat-label">Accuracy Rate</span>
            </div>

            <div class="comp-stat-box">
              <span class="comp-stat-num">${durationMins}m</span>
              <span class="comp-stat-label">Study Time</span>
            </div>
          </div>

          <div class="completion-actions" style="margin-top: 1.5rem; display: flex; flex-wrap: wrap; gap: 0.75rem; justify-content: center;">
            <button class="btn btn-primary btn-lg" id="btn-comp-dashboard">
              Back to Dashboard
            </button>
            ${isDaily ? `
              <button class="btn btn-outline btn-lg" id="btn-comp-endless">
                Keep Practicing (Endless Mode)
              </button>
            ` : `
              <button class="btn btn-outline btn-lg" id="btn-comp-decks">
                📁 Folders &amp; Decks
              </button>
              <button class="btn btn-warning btn-lg" id="btn-comp-reset-progress">
                🔄 Reset &amp; Practice Again
              </button>
            `}
            ${canUndo ? `
              <button class="btn btn-ghost btn-sm" id="btn-comp-undo" title="Undo last card rating (Hotkey: Z)">
                ↩️ Undo Last Rating
              </button>
            ` : ''}
          </div>
        </div>
      </div>
    `;

    this._launchConfetti();
    this._wireCompletionNavigation();
  }

  _wireCompletionNavigation() {
    const btnDash = this.container.querySelector('#btn-comp-dashboard');
    if (btnDash) {
      btnDash.addEventListener('click', () => {
        this.destroy();
        this.navigateTo('dashboard');
      });
    }

    const btnDecks = this.container.querySelector('#btn-comp-decks');
    if (btnDecks) {
      btnDecks.addEventListener('click', () => {
        this.destroy();
        this.navigateTo('decks');
      });
    }

    const btnEndless = this.container.querySelector('#btn-comp-endless');
    if (btnEndless) {
      btnEndless.addEventListener('click', () => {
        this.start({ mode: 'endless', groupId: this.session.groupId });
      });
    }

    const btnCompUndo = this.container.querySelector('#btn-comp-undo');
    if (btnCompUndo) {
      btnCompUndo.addEventListener('click', () => this._undoLastRating());
    }

    const btnReset = this.container.querySelector('#btn-comp-reset-progress');
    if (btnReset) {
      btnReset.addEventListener('click', async () => {
        const confirmed = await confirmDialog({
          title: 'Reset Review Progress',
          message: `Reset review progress for "${this.session.groupName}"? All cards will return to the review queue as new cards.`,
          confirmText: 'Reset & Study Again'
        });
        if (confirmed) {
          if (this.session.groupId) {
            await storage.resetReviewData(this.session.groupId, true);
          } else {
            const settings = await storage.getSettings();
            if (settings.focusedGroupIds?.length > 0) {
              for (const gid of settings.focusedGroupIds) {
                await storage.resetReviewData(gid, true);
              }
            } else {
              await storage.resetReviewData(null, true);
            }
          }
          window.dispatchEvent(new CustomEvent('groups-updated'));
          this.start({ mode: 'endless', groupId: this.session.groupId });
        }
      });
    }
  }

  _launchConfetti() {
    const canvas = this.container.querySelector('#confetti-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    const pieces = [];
    const colors = ['#c05638', '#38734e', '#b87320', '#b83a3a', '#e07a57', '#d99436'];

    for (let i = 0; i < 90; i++) {
      pieces.push({
        x: Math.random() * canvas.width,
        y: Math.random() * canvas.height - canvas.height,
        size: Math.random() * 8 + 4,
        color: colors[Math.floor(Math.random() * colors.length)],
        velX: (Math.random() - 0.5) * 3,
        velY: Math.random() * 4 + 2,
        rot: Math.random() * 360,
        rotSpeed: (Math.random() - 0.5) * 5
      });
    }

    let frameCount = 0;
    const animate = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const p of pieces) {
        p.x += p.velX;
        p.y += p.velY;
        p.rot += p.rotSpeed;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate((p.rot * Math.PI) / 180);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size);
        ctx.restore();
      }
      frameCount++;
      if (frameCount < 160) {
        requestAnimationFrame(animate);
      } else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    };
    animate();
  }

  async _openCardEditorForCurrentCard() {
    if (!this.session || this.session.currentIndex >= this.session.cards.length) return;
    const currentItem = this.session.cards[this.session.currentIndex];
    const masterId = currentItem.parentCard?.id || currentItem.id;
    const masterCard = (await storage.getCard(masterId)) || currentItem.parentCard || currentItem;

    if (window.app && window.app.cardEditor) {
      window.app.cardEditor.open({ card: masterCard, fromStudy: true });
    }
  }

  _setupCardEditorListeners() {
    this._cleanupCardEditorListeners();

    this._onCardSaved = (e) => {
      if (!this.session || this.session.currentIndex >= this.session.cards.length) return;
      const updatedCard = e.detail?.card;
      if (!updatedCard) return;

      const currentItem = this.session.cards[this.session.currentIndex];
      const masterId = currentItem.parentCard?.id || currentItem.id;

      if (masterId === updatedCard.id) {
        for (let i = 0; i < this.session.cards.length; i++) {
          const item = this.session.cards[i];
          if ((item.parentCard?.id || item.id) === updatedCard.id) {
            this.session.cards[i] = {
              ...item,
              ...updatedCard,
              reviewItemId: item.reviewItemId,
              targetOcclusionIndex: item.targetOcclusionIndex,
              targetClozeNum: item.targetClozeNum,
              isReverse: item.isReverse,
              parentCard: updatedCard,
              srs: item.srs
            };
          }
        }
        this._renderCurrentCard();
        showToast('Card updated! Resumed review.', 'success');
      }
    };

    this._onCardDeleted = (e) => {
      if (!this.session || this.session.cards.length === 0) return;
      const deletedId = e.detail?.cardId;
      if (!deletedId) return;

      this.session.cards = this.session.cards.filter(c => (c.parentCard?.id || c.id) !== deletedId);

      if (this.session.cards.length === 0) {
        this._renderCompletion();
      } else {
        if (this.session.currentIndex >= this.session.cards.length) {
          this.session.currentIndex = Math.max(0, this.session.cards.length - 1);
        }
        this.session.isFlipped = false;
        this._renderCurrentCard();
        showToast('Card deleted. Resumed review.', 'info');
      }
    };

    window.addEventListener('card-saved', this._onCardSaved);
    window.addEventListener('card-deleted', this._onCardDeleted);
  }

  _cleanupCardEditorListeners() {
    if (this._onCardSaved) {
      window.removeEventListener('card-saved', this._onCardSaved);
      this._onCardSaved = null;
    }
    if (this._onCardDeleted) {
      window.removeEventListener('card-deleted', this._onCardDeleted);
      this._onCardDeleted = null;
    }
  }
}
