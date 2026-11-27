/**
 * Card Editor Modal
 * Rich card creator supporting: Basic, Reversible, Cloze, and Image Occlusion,
 * with multi-image attachments available on any card type (Basic, Reversible, Cloze).
 */

import { storage } from '../storage.js';
import { CARD_TYPES, OCCLUSION_MODES, GROUP_TYPES, createCard, createGroup, getClozeNumbers, sanitizeCardImages } from '../models.js';
import { OcclusionEditor } from '../occlusionCanvas.js';
import { escapeHtml, cleanCardText, getGroupLevelLabel, openImageLightbox, confirmDialog, showToast } from '../utils.js';

export class CardEditorModal {
  constructor() {
    this.modalEl = null;
    this.currentCard = null;
    this.occlusionEditor = null;
    this.activeType = CARD_TYPES.BASIC;
    this.cardsAddedCount = 0;
    this.attachedImages = [];
    this._lastSelectedGroupId = null;
    this._feedbackTimeout = null;
    this._createDOM();
  }

  _createDOM() {
    this.modalEl = document.createElement('div');
    this.modalEl.className = 'modal-backdrop hidden';
    this.modalEl.id = 'card-editor-modal';
    this.modalEl.innerHTML = `
      <div class="modal-window modal-wide animate-scale-up">
        <div class="modal-header">
          <h3 id="card-editor-title">Create Flashcard</h3>
          <button class="btn-close" id="btn-close-card-editor" title="Close (Esc)">&times;</button>
        </div>

        <div class="modal-body">
          <form id="card-editor-form">
            <!-- 1. Destination Deck / Subject Selection & Quick Creation -->
            <div class="form-group card-deck-selector-group" style="margin-bottom: 1.15rem; padding-bottom: 0.95rem; border-bottom: 1px solid var(--border-color, #e5e7eb);">
              <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.4rem;">
                <label class="form-label" for="card-group-select" style="margin-bottom: 0; font-weight: 600;">
                  🎴 Destination Deck / Folder
                </label>
                <button type="button" class="btn btn-ghost btn-xs" id="btn-toggle-inline-new-deck" style="color: var(--primary); font-weight: 600; font-size: 0.82rem; padding: 2px 8px; border-radius: 4px;">
                  ➕ Create New Deck
                </button>
              </div>
              <select class="form-input" id="card-group-select" required></select>

              <!-- Inline New Deck Form -->
              <div id="inline-new-deck-panel" class="hidden" style="margin-top: 0.6rem; padding: 0.75rem 0.9rem; background: var(--bg-surface-hover, #f3f4f6); border-radius: 8px; border: 1px dashed var(--border-color, #d1d5db);">
                <div style="font-size: 0.82rem; font-weight: 600; margin-bottom: 0.35rem; color: var(--text-main);">
                  New Deck Name
                </div>
                <div style="display: flex; gap: 0.5rem; align-items: center;">
                  <input type="text" class="form-input" id="input-inline-deck-name" placeholder="e.g., Biology Unit 3" style="flex: 1; font-size: 0.88rem; padding: 0.45rem 0.65rem;" />
                  <button type="button" class="btn btn-primary btn-sm" id="btn-inline-save-deck" style="white-space: nowrap; font-size: 0.82rem; padding: 0.45rem 0.8rem;">Create &amp; Select</button>
                  <button type="button" class="btn btn-ghost btn-sm" id="btn-inline-cancel-deck" style="font-size: 0.82rem; padding: 0.45rem 0.6rem;">Cancel</button>
                </div>
              </div>
            </div>

            <!-- 2. Card Type Selector -->
            <div class="form-group" style="margin-bottom: 1.15rem;">
              <label class="form-label" style="font-weight: 600;">Card Type</label>
              <div class="type-selector-pills">
                <button type="button" class="pill-btn active" data-type="${CARD_TYPES.BASIC}">Basic (Q &amp; A)</button>
                <button type="button" class="pill-btn" data-type="${CARD_TYPES.REVERSIBLE}">Reversible (2-Way)</button>
                <button type="button" class="pill-btn" data-type="${CARD_TYPES.CLOZE}">Cloze (Fill-in-Blank)</button>
                <button type="button" class="pill-btn" data-type="${CARD_TYPES.IMAGE_OCCLUSION}">Image Occlusion</button>
              </div>
            </div>

            <!-- Dynamic Fields Container -->
            <div id="dynamic-fields-area">
              <!-- Basic & Reversible Fields -->
              <div class="card-type-section" id="section-basic">
                <div class="form-group">
                  <label class="form-label" for="input-card-front" id="label-card-front">Front (Prompt / Question)</label>
                  <textarea class="form-input form-textarea" id="input-card-front" rows="3" placeholder="What is the powerhouse of the cell?"></textarea>
                </div>

                <div class="form-group">
                  <label class="form-label" for="input-card-back" id="label-card-back">Back (Answer)</label>
                  <textarea class="form-input form-textarea" id="input-card-back" rows="3" placeholder="The Mitochondria"></textarea>
                </div>
              </div>

              <!-- Cloze Deletion Fields -->
              <div class="card-type-section hidden" id="section-cloze">
                <div class="cloze-toolbar">
                  <span class="cloze-tip">Highlight text to create a blank:</span>
                  <div style="display: flex; gap: 0.5rem; flex-wrap: wrap;">
                    <button type="button" class="btn btn-secondary btn-xs" id="btn-insert-cloze-new" title="Create a new deletion card (c1, c2, c3...) [Ctrl+Shift+C]">
                      [ ... ] New Blank (c1, c2...)
                    </button>
                    <button type="button" class="btn btn-outline btn-xs" id="btn-insert-cloze-same" title="Create blank with same number to test together [Alt+Shift+C]">
                      [ ... ] Same Number
                    </button>
                  </div>
                </div>
                <div class="form-group">
                  <label class="form-label" for="input-cloze-text">Cloze Text</label>
                  <textarea class="form-input form-textarea" id="input-cloze-text" rows="4" placeholder="Photosynthesis occurs in the {{c1::chloroplasts}} using {{c2::sunlight}}. Use {{c1::same number}} to group blanks together."></textarea>
                  <span class="form-helper" style="display: block; margin-top: 5px; font-size: 0.78rem; color: var(--text-muted);">
                    💡 Each cloze number (c1, c2, c3...) creates a separate review card. Blanks with the same number (e.g. c1) are tested together while other blanks remain visible.
                  </span>
                </div>

                <div class="form-group">
                  <label class="form-label" for="input-cloze-extra">Extra Notes / Back Explanation (Optional)</label>
                  <textarea class="form-input form-textarea" id="input-cloze-extra" rows="2" placeholder="Additional explanation or context shown after revealing the blank"></textarea>
                </div>
              </div>

              <!-- Shared Image Attachments Panel (Available for Basic, Reversible, and Cloze cards!) -->
              <div class="card-type-section" id="section-image-attachments" style="margin-top: 0.85rem; padding-top: 0.85rem; border-top: 1px dashed var(--border-color);">
                <div class="form-group">
                  <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.45rem;">
                    <label class="form-label" style="margin-bottom: 0; font-weight: 600;">
                      🖼️ Attached Images (Optional — Question or Answer side)
                    </label>
                    <span class="text-muted" style="font-size: 0.8rem; font-weight: 500;" id="image-attachments-count">
                      0 images attached
                    </span>
                  </div>

                  <!-- Email-recipient style chips container -->
                  <div id="image-chips-container" class="image-chips-container">
                    <span class="empty-chips-msg">No images attached. Browse, paste from clipboard (Ctrl+V), or attach a URL below.</span>
                  </div>

                  <div style="display: flex; gap: 0.65rem; flex-wrap: wrap; align-items: stretch; margin-top: 0.55rem;">
                    <div class="image-upload-zone" id="image-upload-dropzone" style="flex: 1 1 240px; padding: 0.65rem 1rem;">
                      <input type="file" id="input-image-file" accept="image/*" multiple class="file-input-hidden"/>
                      <div class="upload-zone-content" style="flex-direction: row; justify-content: center; gap: 0.5rem; font-size: 0.84rem;">
                        <span class="upload-icon" style="font-size: 1.15rem;">📁</span>
                        <span>Upload image(s) or paste (Ctrl+V)</span>
                      </div>
                    </div>

                    <div class="image-url-row" style="flex: 1 1 240px; display: flex; gap: 0.45rem; align-items: center;">
                      <input type="url" class="form-input" id="input-image-url" placeholder="Or paste image URL (https://...)" style="flex: 1; font-size: 0.85rem; padding: 0.5rem 0.75rem;"/>
                      <button type="button" class="btn btn-secondary btn-sm" id="btn-add-image-url" style="white-space: nowrap;">
                        + Attach URL
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <!-- Image Occlusion Fields -->
              <div class="card-type-section hidden" id="section-occlusion">
                <div class="form-group">
                  <label class="form-label" for="input-occ-title">Card Title / Question</label>
                  <input type="text" class="form-input" id="input-occ-title" placeholder="Cell diagram: identify labeled organelles"/>
                </div>

                <div class="form-group">
                  <label class="form-label">Occlusion Diagram Image</label>
                  <div class="image-upload-zone" id="occ-upload-dropzone">
                    <input type="file" id="input-occ-file" accept="image/*" class="file-input-hidden"/>
                    <div class="upload-zone-content">
                      <span class="upload-icon">🖼️</span>
                      <span>Click to upload diagram, or paste image (Ctrl+V)</span>
                    </div>
                  </div>
                  <div class="image-url-row" style="margin-top: 8px;">
                    <input type="url" class="form-input" id="input-occ-url" placeholder="Or enter diagram image URL"/>
                  </div>
                </div>

                <!-- Occlusion Review Mode Options -->
                <div class="form-group" style="margin-top: 10px;">
                  <label class="form-label">Occlusion Review Mode</label>
                  <div class="occ-mode-selector-group">
                    <label class="occ-mode-option">
                      <input type="radio" name="input-occ-mode" value="hide_all_guess_one" checked/>
                      <div class="occ-mode-card">
                        <span class="occ-mode-title">Hide All, Guess One</span>
                        <span class="occ-mode-desc">All labels covered. Test one target label marked with ?</span>
                      </div>
                    </label>
                    <label class="occ-mode-option">
                      <input type="radio" name="input-occ-mode" value="hide_all_guess_all"/>
                      <div class="occ-mode-card">
                        <span class="occ-mode-title">Hide All, Guess All</span>
                        <span class="occ-mode-desc">All labels covered. Recall all diagram labels at once.</span>
                      </div>
                    </label>
                    <label class="occ-mode-option">
                      <input type="radio" name="input-occ-mode" value="hide_one_guess_one"/>
                      <div class="occ-mode-card">
                        <span class="occ-mode-title">Hide One, Guess One</span>
                        <span class="occ-mode-desc">Only target is covered. Other diagram labels stay visible as hints.</span>
                      </div>
                    </label>
                  </div>
                </div>

                <!-- Occlusion Canvas Area -->
                <div id="occlusion-editor-container" class="occlusion-canvas-outer hidden">
                  <div class="occlusion-toolbar" style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 0.75rem;">
                    <div>
                      <span class="occlusion-helper" style="font-weight: 700;">Drag on the diagram to draw occlusion boxes:</span>
                      <span id="occ-box-count-badge" class="badge badge-neutral" style="margin-left: 0.5rem;">0 boxes</span>
                    </div>
                    <div style="display: flex; gap: 0.5rem;">
                      <button type="button" class="btn btn-outline btn-xs" id="btn-delete-occ-box" disabled>
                        🗑️ Delete Selected
                      </button>
                      <button type="button" class="btn btn-ghost btn-xs text-danger" id="btn-clear-all-occ-boxes">
                        Clear All
                      </button>
                    </div>
                  </div>

                  <div id="occlusion-canvas-mount"></div>
                </div>
              </div>
            </div>

            <!-- Hint & Tags -->
            <div class="form-row-2" style="margin-top: 14px;">
              <div class="form-group">
                <label class="form-label" for="input-card-hint">Hint (Optional)</label>
                <input type="text" class="form-input" id="input-card-hint" placeholder="Helpful hint without giving away the answer"/>
              </div>

              <div class="form-group">
                <label class="form-label" for="input-card-tags">Tags (comma separated)</label>
                <input type="text" class="form-input" id="input-card-tags" placeholder="biology, exam-prep"/>
              </div>
            </div>

            <div class="modal-footer" style="display: flex; align-items: center; justify-content: flex-end; gap: 0.65rem; flex-wrap: wrap;">
              <button type="button" class="btn btn-ghost text-danger hidden" id="btn-delete-card" style="margin-right: auto;" title="Permanently delete this flashcard">🗑️ Delete Card</button>
              <div id="card-added-feedback" class="hidden" style="margin-right: auto; font-size: 0.88rem; font-weight: 600; color: var(--success, #16a34a); display: flex; align-items: center; gap: 0.35rem;">
                <span id="card-added-feedback-text">✅ Card added!</span>
              </div>
              <button type="button" class="btn btn-secondary" id="btn-cancel-card">Cancel</button>
              <button type="button" class="btn btn-outline" id="btn-add-card-continue" title="Save this card and keep dialog open to add another (Ctrl+Enter)">➕ Add &amp; Create Another</button>
              <button type="submit" class="btn btn-primary" id="btn-save-card">Save Flashcard</button>
            </div>
          </form>
        </div>
      </div>
    `;

    document.body.appendChild(this.modalEl);
    this._attachEvents();
  }

  async open(options = {}) {
    this.currentCard = options.card || null;
    this.cardsAddedCount = 0;

    const feedbackEl = this.modalEl.querySelector('#card-added-feedback');
    if (feedbackEl) feedbackEl.classList.add('hidden');
    this._toggleInlineNewDeckPanel(false);

    const groups = await storage.getGroups();
    this._populateGroupSelect(groups, options.defaultGroupId || (this.currentCard ? this.currentCard.groupId : null));

    const titleEl = this.modalEl.querySelector('#card-editor-title');
    const btnCancel = this.modalEl.querySelector('#btn-cancel-card');
    const btnAddContinue = this.modalEl.querySelector('#btn-add-card-continue');
    const btnSave = this.modalEl.querySelector('#btn-save-card');
    const btnDelete = this.modalEl.querySelector('#btn-delete-card');

    if (this.currentCard) {
      titleEl.textContent = 'Edit Flashcard';
      btnCancel.textContent = 'Cancel';
      btnSave.textContent = 'Save Changes';
      if (btnAddContinue) btnAddContinue.classList.add('hidden');
      if (btnDelete) btnDelete.classList.remove('hidden');
      const rawType = this.currentCard.type || CARD_TYPES.BASIC;
      this.activeType = rawType === CARD_TYPES.IMAGE ? CARD_TYPES.BASIC : rawType;
      this._populateCardData(this.currentCard);
    } else {
      titleEl.textContent = 'Create Flashcard';
      btnCancel.textContent = 'Cancel';
      btnSave.textContent = 'Save & Close';
      if (btnAddContinue) btnAddContinue.classList.remove('hidden');
      if (btnDelete) btnDelete.classList.add('hidden');
      this.activeType = CARD_TYPES.BASIC;
      this._resetForm();
    }

    this._switchTypeTab(this.activeType);
    this.modalEl.classList.remove('hidden');

    setTimeout(() => {
      if (!this.currentCard) {
        const frontInput = this.modalEl.querySelector('#input-card-front');
        if (frontInput) frontInput.focus();
      }
    }, 80);
  }

  close() {
    this.modalEl.classList.add('hidden');
    this.currentCard = null;
    this.cardsAddedCount = 0;
    this._toggleInlineNewDeckPanel(false);
    if (this._feedbackTimeout) {
      clearTimeout(this._feedbackTimeout);
      this._feedbackTimeout = null;
    }
  }

  _populateGroupSelect(groups, selectedId) {
    const select = this.modalEl.querySelector('#card-group-select');
    select.innerHTML = '';

    const groupMap = new Map(groups.map(g => [g.id, { ...g, children: [] }]));
    const roots = [];
    for (const g of groupMap.values()) {
      if (g.parentId && groupMap.has(g.parentId)) {
        groupMap.get(g.parentId).children.push(g);
      } else {
        roots.push(g);
      }
    }

    let matched = false;
    const appendOptions = (nodes, depth) => {
      for (const node of nodes) {
        const opt = document.createElement('option');
        opt.value = node.id;
        const prefix = depth > 0 ? '— '.repeat(depth) : '';
        opt.textContent = `${prefix}${node.name} (${getGroupLevelLabel(node.type)})`;
        if (node.id === selectedId) {
          opt.selected = true;
          matched = true;
        }
        select.appendChild(opt);

        if (node.children && node.children.length > 0) {
          appendOptions(node.children, depth + 1);
        }
      }
    };

    appendOptions(roots, 0);

    const createOpt = document.createElement('option');
    createOpt.value = '__create_new__';
    createOpt.textContent = '➕ Create New Deck...';
    select.appendChild(createOpt);

    if (matched) {
      this._lastSelectedGroupId = selectedId;
    } else if (select.options.length > 1 && select.options[0].value !== '__create_new__') {
      this._lastSelectedGroupId = select.options[0].value;
      select.value = this._lastSelectedGroupId;
    }
  }

  _toggleInlineNewDeckPanel(forceState) {
    const panel = this.modalEl.querySelector('#inline-new-deck-panel');
    if (!panel) return;
    const isHidden = panel.classList.contains('hidden');
    const show = typeof forceState === 'boolean' ? forceState : isHidden;
    panel.classList.toggle('hidden', !show);
    if (show) {
      const input = this.modalEl.querySelector('#input-inline-deck-name');
      if (input) {
        input.focus();
        input.select();
      }
    }
  }

  async _createInlineDeck() {
    const input = this.modalEl.querySelector('#input-inline-deck-name');
    if (!input) return null;
    const name = input.value.trim();
    if (!name) {
      input.focus();
      return null;
    }

    const newDeck = createGroup({
      name,
      type: GROUP_TYPES.CUSTOM
    });
    await storage.saveGroup(newDeck);
    window.dispatchEvent(new CustomEvent('groups-updated'));

    const groups = await storage.getGroups();
    this._populateGroupSelect(groups, newDeck.id);
    this._lastSelectedGroupId = newDeck.id;
    input.value = '';
    this._toggleInlineNewDeckPanel(false);
    showToast(`Created deck "${name}"`, 'success');
    return newDeck;
  }

  _switchTypeTab(type) {
    const normalizedType = type === CARD_TYPES.IMAGE ? CARD_TYPES.BASIC : type;
    this.activeType = normalizedType;

    this.modalEl.querySelectorAll('.pill-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.type === normalizedType);
    });

    const secBasic = this.modalEl.querySelector('#section-basic');
    const secCloze = this.modalEl.querySelector('#section-cloze');
    const secImages = this.modalEl.querySelector('#section-image-attachments');
    const secOcc = this.modalEl.querySelector('#section-occlusion');

    const isBasicOrRev = normalizedType === CARD_TYPES.BASIC || normalizedType === CARD_TYPES.REVERSIBLE;
    secBasic.classList.toggle('hidden', !isBasicOrRev);
    secCloze.classList.toggle('hidden', normalizedType !== CARD_TYPES.CLOZE);
    secImages.classList.toggle('hidden', normalizedType === CARD_TYPES.IMAGE_OCCLUSION);
    secOcc.classList.toggle('hidden', normalizedType !== CARD_TYPES.IMAGE_OCCLUSION);

    const lblFront = this.modalEl.querySelector('#label-card-front');
    const lblBack = this.modalEl.querySelector('#label-card-back');
    if (lblFront && lblBack) {
      if (normalizedType === CARD_TYPES.REVERSIBLE) {
        lblFront.textContent = 'Side 1 (Term / Prompt — Tested Both Ways)';
        lblBack.textContent = 'Side 2 (Definition / Answer — Tested Both Ways)';
      } else {
        lblFront.textContent = 'Front (Prompt / Question)';
        lblBack.textContent = 'Back (Answer)';
      }
    }
  }

  _renderImageChips() {
    const container = this.modalEl.querySelector('#image-chips-container');
    const countEl = this.modalEl.querySelector('#image-attachments-count');
    if (!container) return;

    if (countEl) {
      const count = this.attachedImages.length;
      countEl.textContent = `${count} ${count === 1 ? 'image' : 'images'} attached`;
    }

    if (this.attachedImages.length === 0) {
      container.innerHTML = `
        <span class="empty-chips-msg">No images attached. Browse, paste from clipboard (Ctrl+V), or attach a URL below.</span>
      `;
      return;
    }

    container.innerHTML = this.attachedImages.map((img) => {
      const isFront = img.side === 'front';
      const sideText = isFront ? '📌 Question (Front)' : '📌 Answer (Back)';
      return `
        <div class="image-recipient-chip" data-img-id="${escapeHtml(img.id)}">
          <div class="chip-preview-thumb" data-img-url="${escapeHtml(img.url)}" title="Click to preview image full-size">
            <img src="${escapeHtml(img.url)}" alt="thumbnail" />
          </div>
          <span class="chip-name" title="${escapeHtml(img.name || 'Image Attachment')}">${escapeHtml(img.name || 'Image Attachment')}</span>
          <button type="button" class="btn-chip-side-toggle ${isFront ? 'side-front' : 'side-back'}" data-img-id="${escapeHtml(img.id)}" title="Click to toggle placement between Question (Front) and Answer (Back)">
            ${sideText}
          </button>
          <button type="button" class="btn-chip-preview" data-img-url="${escapeHtml(img.url)}" title="View full size">🔍</button>
          <button type="button" class="btn-chip-remove" data-img-id="${escapeHtml(img.id)}" title="Remove image">&times;</button>
        </div>
      `;
    }).join('');

    container.querySelectorAll('.chip-preview-thumb, .btn-chip-preview').forEach(el => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const url = el.dataset.imgUrl;
        if (url) openImageLightbox(url, 'Attached Image Preview');
      });
    });

    container.querySelectorAll('.btn-chip-side-toggle').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._toggleImageSide(btn.dataset.imgId);
      });
    });

    container.querySelectorAll('.btn-chip-remove').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this._removeAttachedImage(btn.dataset.imgId);
      });
    });
  }

  _addAttachedImage(url, name = '', side = 'back') {
    if (!url) return;
    const count = this.attachedImages.length + 1;
    const cleanName = name || `Image Attachment ${count}`;
    const id = `img_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    this.attachedImages.push({
      id,
      url,
      name: cleanName,
      side: side === 'front' ? 'front' : 'back'
    });
    this._renderImageChips();
  }

  _removeAttachedImage(id) {
    this.attachedImages = this.attachedImages.filter(img => img.id !== id);
    this._renderImageChips();
  }

  _toggleImageSide(id) {
    const item = this.attachedImages.find(img => img.id === id);
    if (item) {
      item.side = item.side === 'front' ? 'back' : 'front';
      this._renderImageChips();
    }
  }

  _populateCardData(card) {
    const sanitized = sanitizeCardImages({ ...card });

    const frontClean = cleanCardText(sanitized.front || '');
    const backClean = cleanCardText(sanitized.back || '');
    const clozeClean = cleanCardText(sanitized.clozeText || sanitized.front || '');

    this.modalEl.querySelector('#input-card-front').value = frontClean;
    this.modalEl.querySelector('#input-card-back').value = backClean;
    this.modalEl.querySelector('#input-cloze-text').value = clozeClean;
    this.modalEl.querySelector('#input-cloze-extra').value = backClean;
    this.modalEl.querySelector('#input-image-url').value = '';
    this.modalEl.querySelector('#input-occ-title').value = frontClean;
    this.modalEl.querySelector('#input-occ-url').value = sanitized.type === CARD_TYPES.IMAGE_OCCLUSION ? (sanitized.imageUrl || '') : '';
    this.modalEl.querySelector('#input-card-hint').value = sanitized.hint || '';
    this.modalEl.querySelector('#input-card-tags').value = (sanitized.tags || []).join(', ');

    const occMode = sanitized.occlusionMode || 'hide_all_guess_one';
    const occRadio = this.modalEl.querySelector(`input[name="input-occ-mode"][value="${occMode}"]`);
    if (occRadio) occRadio.checked = true;

    if (sanitized.type !== CARD_TYPES.IMAGE_OCCLUSION && Array.isArray(sanitized.images) && sanitized.images.length > 0) {
      this.attachedImages = sanitized.images.map((img, idx) => ({
        id: img.id || `img_${idx + 1}`,
        url: img.url,
        name: img.name || `Image Attachment ${idx + 1}`,
        side: img.side || 'back'
      }));
    } else if (sanitized.type !== CARD_TYPES.IMAGE_OCCLUSION && sanitized.imageUrl) {
      this.attachedImages = [{
        id: 'img_1',
        url: sanitized.imageUrl,
        name: 'Image Attachment 1',
        side: sanitized.imageSide || 'back'
      }];
    } else {
      this.attachedImages = [];
    }

    this._renderImageChips();

    if (sanitized.imageUrl && sanitized.type === CARD_TYPES.IMAGE_OCCLUSION) {
      this._initOcclusionEditor(sanitized.imageUrl, sanitized.imageOcclusions || []);
    }
  }

  _resetForm() {
    this.modalEl.querySelector('#card-editor-form').reset();
    if (this._lastSelectedGroupId) {
      const select = this.modalEl.querySelector('#card-group-select');
      if (select) select.value = this._lastSelectedGroupId;
    }
    const defaultOccRadio = this.modalEl.querySelector('input[name="input-occ-mode"][value="hide_all_guess_one"]');
    if (defaultOccRadio) defaultOccRadio.checked = true;
    this.attachedImages = [];
    this._renderImageChips();
    this.modalEl.querySelector('#occlusion-editor-container').classList.add('hidden');
    if (this.occlusionEditor) {
      this.occlusionEditor.destroy();
      this.occlusionEditor = null;
    }
    this._toggleInlineNewDeckPanel(false);
  }

  _clearCardInputs() {
    this.modalEl.querySelector('#input-card-front').value = '';
    this.modalEl.querySelector('#input-card-back').value = '';
    this.modalEl.querySelector('#input-cloze-text').value = '';
    this.modalEl.querySelector('#input-cloze-extra').value = '';
    this.modalEl.querySelector('#input-image-url').value = '';
    this.modalEl.querySelector('#input-occ-title').value = '';
    this.modalEl.querySelector('#input-occ-url').value = '';
    this.modalEl.querySelector('#input-card-hint').value = '';
    this.modalEl.querySelector('#input-card-tags').value = '';

    this.attachedImages = [];
    this._renderImageChips();

    const fileInput = this.modalEl.querySelector('#input-image-file');
    if (fileInput) fileInput.value = '';

    const occFileInput = this.modalEl.querySelector('#input-occ-file');
    if (occFileInput) occFileInput.value = '';

    const occContainer = this.modalEl.querySelector('#occlusion-editor-container');
    if (occContainer) occContainer.classList.add('hidden');
    if (this.occlusionEditor) {
      this.occlusionEditor.destroy();
      this.occlusionEditor = null;
    }

    setTimeout(() => {
      if (this.activeType === CARD_TYPES.CLOZE) {
        this.modalEl.querySelector('#input-cloze-text')?.focus();
      } else if (this.activeType === CARD_TYPES.IMAGE_OCCLUSION) {
        this.modalEl.querySelector('#input-occ-title')?.focus();
      } else {
        this.modalEl.querySelector('#input-card-front')?.focus();
      }
    }, 50);
  }

  _initOcclusionEditor(url, initialBoxes = []) {
    if (this.occlusionEditor) {
      this.occlusionEditor.destroy();
    }

    const container = this.modalEl.querySelector('#occlusion-canvas-mount');
    const outer = this.modalEl.querySelector('#occlusion-editor-container');
    outer.classList.remove('hidden');

    const btnDelete = this.modalEl.querySelector('#btn-delete-occ-box');
    const btnClearAll = this.modalEl.querySelector('#btn-clear-all-occ-boxes');
    const countBadge = this.modalEl.querySelector('#occ-box-count-badge');

    const updateBadge = (count) => {
      if (countBadge) {
        countBadge.textContent = `${count} ${count === 1 ? 'box' : 'boxes'}`;
        countBadge.className = count > 0 ? 'badge badge-due' : 'badge badge-neutral';
      }
    };

    updateBadge(initialBoxes.length);

    this.occlusionEditor = new OcclusionEditor(container, {
      imageUrl: url,
      initialBoxes,
      onChange: (boxes, selectedBoxId) => {
        updateBadge(boxes.length);
        if (btnDelete) btnDelete.disabled = !selectedBoxId;
      }
    });

    if (btnDelete) {
      btnDelete.onclick = () => {
        if (this.occlusionEditor) this.occlusionEditor.deleteSelectedBox();
      };
    }

    if (btnClearAll) {
      btnClearAll.onclick = async () => {
        if (!this.occlusionEditor || this.occlusionEditor.getBoxes().length === 0) return;
        const confirmed = await confirmDialog({
          title: 'Clear All Occlusion Boxes',
          message: 'Remove all drawn occlusion boxes from this diagram?',
          confirmText: 'Clear Boxes',
          danger: true
        });
        if (confirmed) {
          this.occlusionEditor.setBoxes([]);
          updateBadge(0);
          if (btnDelete) btnDelete.disabled = true;
        }
      };
    }
  }

  _attachEvents() {
    this.modalEl.querySelector('#btn-close-card-editor').onclick = () => this.close();
    this.modalEl.querySelector('#btn-cancel-card').onclick = () => this.close();

    // Close on backdrop click or Escape key
    this.modalEl.addEventListener('click', (e) => {
      if (e.target === this.modalEl) this.close();
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.modalEl.classList.contains('hidden')) {
        if (document.getElementById('app-confirm-modal')) return;
        const lightbox = document.getElementById('image-lightbox-modal');
        if (lightbox && !lightbox.classList.contains('hidden')) return;
        this.close();
      }
    });

    // Inline deck creation events
    const btnToggleDeck = this.modalEl.querySelector('#btn-toggle-inline-new-deck');
    if (btnToggleDeck) {
      btnToggleDeck.onclick = () => this._toggleInlineNewDeckPanel();
    }

    const btnSaveInlineDeck = this.modalEl.querySelector('#btn-inline-save-deck');
    if (btnSaveInlineDeck) {
      btnSaveInlineDeck.onclick = async () => {
        await this._createInlineDeck();
      };
    }

    const btnCancelInlineDeck = this.modalEl.querySelector('#btn-inline-cancel-deck');
    if (btnCancelInlineDeck) {
      btnCancelInlineDeck.onclick = () => {
        this._toggleInlineNewDeckPanel(false);
        const input = this.modalEl.querySelector('#input-inline-deck-name');
        if (input) input.value = '';
      };
    }

    const inputInlineDeck = this.modalEl.querySelector('#input-inline-deck-name');
    if (inputInlineDeck) {
      inputInlineDeck.addEventListener('keydown', async (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          await this._createInlineDeck();
        } else if (e.key === 'Escape') {
          e.stopPropagation();
          this._toggleInlineNewDeckPanel(false);
        }
      });
    }

    const groupSelect = this.modalEl.querySelector('#card-group-select');
    if (groupSelect) {
      groupSelect.addEventListener('change', () => {
        if (groupSelect.value === '__create_new__') {
          this._toggleInlineNewDeckPanel(true);
          if (this._lastSelectedGroupId) {
            groupSelect.value = this._lastSelectedGroupId;
          }
        } else {
          this._lastSelectedGroupId = groupSelect.value;
        }
      });
    }

    // "Add & Create Another" button
    const btnAddContinue = this.modalEl.querySelector('#btn-add-card-continue');
    if (btnAddContinue) {
      btnAddContinue.onclick = async (e) => {
        e.preventDefault();
        await this._saveCardData(false);
      };
    }

    // "Delete Card" button
    const btnDelete = this.modalEl.querySelector('#btn-delete-card');
    if (btnDelete) {
      btnDelete.onclick = async (e) => {
        e.preventDefault();
        if (!this.currentCard) return;
        const confirmed = await confirmDialog({
          title: 'Delete Flashcard',
          message: 'Are you sure you want to permanently delete this flashcard?',
          confirmText: 'Delete Card',
          danger: true
        });
        if (confirmed) {
          const cardId = this.currentCard.id;
          await storage.deleteCard(cardId);
          window.dispatchEvent(new CustomEvent('card-deleted', { detail: { cardId } }));
          showToast('Flashcard deleted', 'info');
          this.close();
        }
      };
    }

    // Form keydown shortcut: Ctrl+Enter / Cmd+Enter to quickly save card
    const form = this.modalEl.querySelector('#card-editor-form');
    form.addEventListener('keydown', async (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        if (e.target && e.target.id === 'input-inline-deck-name') return;
        e.preventDefault();
        if (!this.currentCard) {
          await this._saveCardData(false);
        } else {
          await this._saveCardData(true);
        }
      }
    });

    // Type pills
    this.modalEl.querySelectorAll('.pill-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this._switchTypeTab(btn.dataset.type);
      });
    });

    // Cloze shortcut buttons & keyboard shortcuts
    const textareaCloze = this.modalEl.querySelector('#input-cloze-text');
    const insertClozeTag = (useNewNumber) => {
      const start = textareaCloze.selectionStart;
      const end = textareaCloze.selectionEnd;
      const val = textareaCloze.value;
      const selected = val.substring(start, end) || 'text';

      const nums = getClozeNumbers(val);
      let clozeNum = 1;
      if (nums.length > 0) {
        const maxNum = Math.max(...nums);
        clozeNum = useNewNumber ? maxNum + 1 : maxNum;
      }

      const replacement = `{{c${clozeNum}::${selected}}}`;
      textareaCloze.value = val.substring(0, start) + replacement + val.substring(end);
      textareaCloze.focus();

      const newStart = start + `{{c${clozeNum}::`.length;
      const newEnd = newStart + selected.length;
      textareaCloze.setSelectionRange(newStart, newEnd);
    };

    const btnClozeNew = this.modalEl.querySelector('#btn-insert-cloze-new');
    const btnClozeSame = this.modalEl.querySelector('#btn-insert-cloze-same');
    if (btnClozeNew) btnClozeNew.onclick = () => insertClozeTag(true);
    if (btnClozeSame) btnClozeSame.onclick = () => insertClozeTag(false);

    if (textareaCloze) {
      textareaCloze.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'c') {
          e.preventDefault();
          insertClozeTag(true);
        } else if (e.altKey && e.shiftKey && e.key.toLowerCase() === 'c') {
          e.preventDefault();
          insertClozeTag(false);
        }
      });
    }

    // Image Upload Dropzone, Multi-file pick & URL Add
    const dropzone = this.modalEl.querySelector('#image-upload-dropzone');
    const fileInput = this.modalEl.querySelector('#input-image-file');
    const urlInput = this.modalEl.querySelector('#input-image-url');
    const btnAddUrl = this.modalEl.querySelector('#btn-add-image-url');

    dropzone.onclick = () => fileInput.click();
    fileInput.onchange = (e) => {
      const files = Array.from(e.target.files || []);
      for (const file of files) {
        const reader = new FileReader();
        reader.onload = (event) => {
          this._addAttachedImage(event.target.result, file.name, 'back');
        };
        reader.readAsDataURL(file);
      }
      fileInput.value = '';
    };

    const handleAddImageUrl = () => {
      const url = urlInput.value.trim();
      if (url) {
        this._addAttachedImage(url, 'Linked Image', 'back');
        urlInput.value = '';
      }
    };
    if (btnAddUrl) btnAddUrl.onclick = handleAddImageUrl;
    if (urlInput) {
      urlInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          handleAddImageUrl();
        }
      });
    }

    // Occlusion Dropzone & File Pick
    const occDropzone = this.modalEl.querySelector('#occ-upload-dropzone');
    const occFileInput = this.modalEl.querySelector('#input-occ-file');
    const occUrlInput = this.modalEl.querySelector('#input-occ-url');

    occDropzone.onclick = () => occFileInput.click();
    occFileInput.onchange = (e) => {
      const file = e.target.files[0];
      if (file) {
        const reader = new FileReader();
        reader.onload = (event) => {
          occUrlInput.value = event.target.result;
          this._initOcclusionEditor(event.target.result, []);
        };
        reader.readAsDataURL(file);
      }
    };
    occUrlInput.oninput = (e) => {
      if (e.target.value) {
        this._initOcclusionEditor(e.target.value, []);
      }
    };

    // Paste handler for images (attaches image to current card type without switching off Basic/Reversible/Cloze!)
    window.addEventListener('paste', (e) => {
      if (this.modalEl.classList.contains('hidden')) return;
      const items = (e.clipboardData || e.originalEvent?.clipboardData)?.items || [];
      for (const item of items) {
        if (item.type.indexOf('image') !== -1) {
          const blob = item.getAsFile();
          const reader = new FileReader();
          reader.onload = (event) => {
            if (this.activeType === CARD_TYPES.IMAGE_OCCLUSION) {
              occUrlInput.value = event.target.result;
              this._initOcclusionEditor(event.target.result, []);
            } else {
              // If user is currently focused in the Front textarea, default pasted image to 'front', else 'back'
              const activeId = document.activeElement?.id || '';
              const side = (activeId === 'input-card-front' || activeId === 'input-cloze-text') ? 'front' : 'back';
              this._addAttachedImage(event.target.result, 'Pasted Image', side);
              showToast(`Attached pasted image to ${side === 'front' ? 'Question (Front)' : 'Answer (Back)'}`, 'success');
            }
          };
          reader.readAsDataURL(blob);
          break;
        }
      }
    });

    // Form submit
    this.modalEl.querySelector('#card-editor-form').onsubmit = async (e) => {
      e.preventDefault();
      await this._saveCardData(true);
    };
  }

  async _handleSave() {
    return this._saveCardData(true);
  }

  async _saveCardData(closeAfter = true) {
    const inlineDeckInput = this.modalEl.querySelector('#input-inline-deck-name');
    if (inlineDeckInput && inlineDeckInput.value.trim()) {
      await this._createInlineDeck();
    }

    const groupSelect = this.modalEl.querySelector('#card-group-select');
    const groupId = groupSelect ? groupSelect.value : '';
    if (!groupId || groupId === '__create_new__') {
      showToast('Please select or create a destination deck.', 'warning');
      return false;
    }

    // If user typed a URL in the image URL box without clicking "+ Attach URL", attach it automatically
    if (this.activeType !== CARD_TYPES.IMAGE_OCCLUSION) {
      const pendingUrl = this.modalEl.querySelector('#input-image-url')?.value.trim();
      if (pendingUrl) {
        this._addAttachedImage(pendingUrl, 'Linked Image', 'back');
        this.modalEl.querySelector('#input-image-url').value = '';
      }
    }

    const hint = this.modalEl.querySelector('#input-card-hint').value.trim();
    const tagsStr = this.modalEl.querySelector('#input-card-tags').value.trim();
    const tags = tagsStr ? tagsStr.split(',').map(t => t.trim()).filter(Boolean) : [];

    let front = '';
    let back = '';
    let clozeText = '';
    let imageUrl = '';
    let imageOcclusions = [];
    const clozeMode = OCCLUSION_MODES.HIDE_ONE_GUESS_ONE;

    const hasFrontImg = this.attachedImages.some(img => img.side === 'front');
    const hasBackImg = this.attachedImages.some(img => img.side !== 'front');

    if (this.activeType === CARD_TYPES.BASIC || this.activeType === CARD_TYPES.REVERSIBLE) {
      front = this.modalEl.querySelector('#input-card-front').value.trim();
      back = this.modalEl.querySelector('#input-card-back').value.trim();
      if ((!front && !hasFrontImg) || (!back && !hasBackImg)) {
        showToast('Please provide a question (or front image) and an answer (or back image).', 'warning');
        return false;
      }
    } else if (this.activeType === CARD_TYPES.CLOZE) {
      clozeText = this.modalEl.querySelector('#input-cloze-text').value.trim();
      back = this.modalEl.querySelector('#input-cloze-extra').value.trim();
      if (!clozeText) {
        showToast('Please enter text for the cloze card.', 'warning');
        return false;
      }
      // If user forgot to insert a {{c1::...}} tag, wrap the text or warn them
      if (getClozeNumbers(clozeText).length === 0) {
        showToast('Tip: Highlight a word and click "[ ... ] New Blank" to create a {{c1::blank}}.', 'warning');
        return false;
      }
      front = 'Cloze: ' + clozeText.substring(0, 45) + (clozeText.length > 45 ? '...' : '');
    }

    let occlusionMode = 'hide_all_guess_one';
    if (this.activeType === CARD_TYPES.IMAGE_OCCLUSION) {
      front = this.modalEl.querySelector('#input-occ-title').value.trim() || 'Identify diagram labels';
      imageUrl = this.modalEl.querySelector('#input-occ-url').value.trim();
      if (!imageUrl) {
        showToast('Please upload or provide an image for the occlusion diagram.', 'warning');
        return false;
      }
      imageOcclusions = this.occlusionEditor ? this.occlusionEditor.getBoxes() : [];
      if (imageOcclusions.length === 0) {
        showToast('Please drag on the image to draw at least one occlusion box.', 'warning');
        return false;
      }
      const modeRadio = this.modalEl.querySelector('input[name="input-occ-mode"]:checked');
      if (modeRadio) occlusionMode = modeRadio.value;
      back = '';
    }

    const isOcclusion = this.activeType === CARD_TYPES.IMAGE_OCCLUSION;
    const savedImages = !isOcclusion ? [...this.attachedImages] : [];

    const cardData = {
      ...(this.currentCard || {}),
      groupId,
      type: this.activeType,
      front,
      back,
      hint,
      clozeText,
      clozeMode,
      clozeSrs: this.currentCard ? this.currentCard.clozeSrs : {},
      images: savedImages,
      imageUrl: isOcclusion ? imageUrl : (savedImages[0]?.url || ''),
      imageSide: !isOcclusion && savedImages.length > 0 ? (savedImages[0].side || 'back') : 'back',
      imageOcclusions,
      occlusionMode,
      boxSrs: this.currentCard ? this.currentCard.boxSrs : {},
      reversibleSrs: this.currentCard ? this.currentCard.reversibleSrs : {},
      tags
    };

    const saved = createCard(cardData);
    await storage.saveCard(saved);

    window.dispatchEvent(new CustomEvent('card-saved', { detail: { card: saved } }));

    if (closeAfter) {
      this.close();
    } else {
      this.cardsAddedCount = (this.cardsAddedCount || 0) + 1;
      const btnCancel = this.modalEl.querySelector('#btn-cancel-card');
      if (btnCancel) btnCancel.textContent = 'Done';

      const selectedOpt = groupSelect.options[groupSelect.selectedIndex];
      const rawDeckName = selectedOpt ? selectedOpt.textContent : 'deck';
      const cleanDeckName = rawDeckName.replace(/^[—\s]+/, '').split(' (')[0];

      const feedbackEl = this.modalEl.querySelector('#card-added-feedback');
      const feedbackText = this.modalEl.querySelector('#card-added-feedback-text');
      if (feedbackEl && feedbackText) {
        feedbackText.textContent = `✅ Card #${this.cardsAddedCount} added to "${cleanDeckName}"!`;
        feedbackEl.classList.remove('hidden');
        if (this._feedbackTimeout) clearTimeout(this._feedbackTimeout);
        this._feedbackTimeout = setTimeout(() => {
          if (feedbackEl) feedbackEl.classList.add('hidden');
        }, 3500);
      }

      this._clearCardInputs();
    }

    return true;
  }
}
