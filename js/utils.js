/**
 * Shared Utilities, Hierarchy Helpers, and Themed UI Feedback (Toasts, Confirm Modals, Lightbox)
 */

/**
 * Safely escape HTML special characters
 * @param {string} str
 * @returns {string}
 */
export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Strip HTML tags, image tags, and HTML entity spaces for clean plain-text display
 * @param {string} str
 * @returns {string}
 */
export function cleanCardText(str) {
  if (!str || typeof str !== 'string') return '';
  return str
    .replace(/<img\b[^>]*>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

/**
 * Format card text for safe rich display in Study View (allows basic formatting tags, strips scripts/handlers)
 * @param {string} str
 * @returns {string}
 */
export function formatCardContent(str) {
  if (!str) return '';
  const cleaned = String(str).replace(/<img\b[^>]*>/gi, '').trim();
  if (/<(b|i|u|strong|em|code|br|p|mark|span|ul|ol|li|sub|sup)\b/i.test(cleaned)) {
    return cleaned
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
      .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
      .replace(/\son\w+\s*=\s*["'][^"']*["']/gi, '')
      .replace(/javascript:/gi, '');
  }
  return escapeHtml(cleaned);
}

/**
 * Render cloze deletion syntax {{c1::answer::hint}} as clean visual pills for card list previews
 * @param {string} rawText
 * @returns {string} HTML string
 */
export function formatClozePreviewHtml(rawText) {
  const clean = cleanCardText(rawText);
  if (!clean) return '';
  const escaped = escapeHtml(clean);
  return escaped.replace(/\{\{c(\d+)::([^}]+?)\}\}/g, (_, num, inner) => {
    const parts = inner.split('::');
    const answer = parts[0] || '...';
    const hint = parts[1] ? ` (${parts[1]})` : '';
    return `<span class="cloze-preview-pill" title="Cloze c${num}${hint}"><span class="cloze-pill-tag">c${num}</span>${answer}</span>`;
  });
}

/**
 * Synchronously collect all descendant group IDs for a parent group from an in-memory groups array
 * @param {string} groupId
 * @param {Array<Object>} groups
 * @returns {Set<string>}
 */
export function getSubgroupIdsSync(groupId, groups = []) {
  const result = new Set();
  if (!groupId || !Array.isArray(groups)) return result;
  const findChildren = (parentId) => {
    for (const g of groups) {
      if (g.parentId === parentId && !result.has(g.id)) {
        result.add(g.id);
        findChildren(g.id);
      }
    }
  };
  findChildren(groupId);
  return result;
}

/**
 * Build an ordered array of ancestor groups from root down to target groupId
 * @param {string} groupId
 * @param {Array<Object>|Map} groupsOrMap
 * @param {string|null} [stopAtGroupId]
 * @returns {Array<Object>}
 */
export function getGroupAncestors(groupId, groupsOrMap, stopAtGroupId = null) {
  const groupMap = groupsOrMap instanceof Map
    ? groupsOrMap
    : new Map((groupsOrMap || []).map(g => [g.id, g]));
  const chain = [];
  const visited = new Set();
  let curr = groupMap.get(groupId);
  while (curr && !visited.has(curr.id) && curr.id !== stopAtGroupId) {
    visited.add(curr.id);
    chain.unshift(curr);
    curr = curr.parentId ? groupMap.get(curr.parentId) : null;
  }
  return chain;
}

/**
 * Get human-friendly emoji icon for a group/folder
 * @param {Object} group
 * @param {boolean} [hasChildren]
 * @returns {string}
 */
export function getGroupIcon(group, hasChildren = false) {
  if (!group) return '📁';
  switch (group.icon) {
    case 'globe': return '🌍';
    case 'dna': return '🧬';
    case 'microscope': return '🔬';
    case 'atom': return '⚛️';
    case 'palette': return '🎨';
    case 'compass': return '🧭';
    default:
      if (group.icon && /\p{Emoji}/u.test(group.icon) && group.icon !== 'folder' && group.icon !== 'deck') {
        return group.icon;
      }
      if (group.type === 'class') return '📚';
      if (hasChildren || group.type === 'unit') return '📁';
      return '📄';
  }
}

/**
 * Get unified, student-friendly label for a group hierarchy level
 * @param {string} type
 * @returns {string}
 */
export function getGroupLevelLabel(type) {
  switch ((type || '').toLowerCase()) {
    case 'class': return 'Class';
    case 'unit': return 'Unit';
    case 'header': return 'Unit';
    case 'lesson': return 'Lesson';
    case 'concept': return 'Concept';
    default: return 'Deck';
  }
}

/**
 * Extract normalized image attachments array from any card
 * @param {Object} card
 * @returns {Array<{id: string, url: string, side: string, name: string}>}
 */
export function getCardImages(card) {
  if (!card) return [];
  if (Array.isArray(card.images) && card.images.length > 0) {
    return card.images;
  }
  if (card.imageUrl && card.type !== 'image_occlusion') {
    return [{
      id: 'img_primary',
      url: card.imageUrl,
      side: card.imageSide || 'back',
      name: 'Image Attachment 1'
    }];
  }
  const extracted = [];
  const scan = (html, side) => {
    if (!html || typeof html !== 'string' || !html.includes('<img')) return;
    const matches = Array.from(html.matchAll(/<img\s+[^>]*?src=["']([^"']+)["'][^>]*>/gi));
    for (const m of matches) {
      extracted.push({
        id: `img_${extracted.length + 1}`,
        url: m[1],
        side,
        name: `Image Attachment ${extracted.length + 1}`
      });
    }
  };
  scan(card.front, 'front');
  scan(card.back, 'back');
  scan(card.clozeText, 'front');
  return extracted;
}

export function getCardFrontImages(card) {
  return getCardImages(card).filter(img => img.side === 'front');
}

export function getCardBackImages(card) {
  return getCardImages(card).filter(img => img.side !== 'front');
}

/**
 * Show a non-blocking floating toast notification
 * @param {string} message
 * @param {'info'|'success'|'warning'|'danger'} [type='info']
 * @param {number} [duration=2600]
 */
let _toastTimer = null;
export function showToast(message, type = 'info', duration = 2600) {
  if (!message) return;
  let toast = document.getElementById('study-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'study-toast';
    toast.className = 'study-toast';
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  toast.setAttribute('data-toast-type', type);
  toast.classList.remove('hidden', 'fade-out');
  toast.classList.add('show');

  if (_toastTimer) clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => {
    toast.classList.add('fade-out');
    setTimeout(() => toast.classList.add('hidden'), 300);
  }, duration);
}

/**
 * Show a themed in-app confirmation modal instead of native window.confirm()
 * @param {Object} options
 * @param {string} [options.title='Confirm Action']
 * @param {string} options.message
 * @param {string} [options.confirmText='Confirm']
 * @param {string} [options.cancelText='Cancel']
 * @param {boolean} [options.danger=false]
 * @returns {Promise<boolean>}
 */
export function confirmDialog({
  title = 'Confirm Action',
  message = 'Are you sure?',
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  danger = false
} = {}) {
  return new Promise((resolve) => {
    let modal = document.getElementById('app-confirm-modal');
    if (modal) modal.remove();

    modal = document.createElement('div');
    modal.id = 'app-confirm-modal';
    modal.className = 'modal-backdrop confirm-modal-backdrop';
    modal.innerHTML = `
      <div class="modal-window confirm-modal-window animate-scale-up" role="dialog" aria-modal="true" aria-labelledby="confirm-modal-title">
        <div class="modal-header">
          <h3 id="confirm-modal-title">${escapeHtml(title)}</h3>
          <button type="button" class="btn-close" id="btn-confirm-close" aria-label="Close">&times;</button>
        </div>
        <div class="modal-body">
          <p class="confirm-modal-message">${escapeHtml(message)}</p>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary" id="btn-confirm-cancel">${escapeHtml(cancelText)}</button>
          <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="btn-confirm-ok">${escapeHtml(confirmText)}</button>
        </div>
      </div>
    `;

    document.body.appendChild(modal);

    const btnOk = modal.querySelector('#btn-confirm-ok');
    const btnCancel = modal.querySelector('#btn-confirm-cancel');
    const btnClose = modal.querySelector('#btn-confirm-close');

    const cleanup = (result) => {
      window.removeEventListener('keydown', onKey);
      modal.remove();
      resolve(result);
    };

    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cleanup(false);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        cleanup(true);
      }
    };

    window.addEventListener('keydown', onKey, true);
    btnOk.addEventListener('click', () => cleanup(true));
    btnCancel.addEventListener('click', () => cleanup(false));
    btnClose.addEventListener('click', () => cleanup(false));
    modal.addEventListener('click', (e) => {
      if (e.target === modal) cleanup(false);
    });

    setTimeout(() => btnOk.focus(), 30);
  });
}

/**
 * Full-screen image preview lightbox
 * @param {string} imgUrl
 * @param {string} [title='Image Preview']
 */
export function openImageLightbox(imgUrl, title = 'Image Preview') {
  if (!imgUrl) return;
  let lightbox = document.getElementById('image-lightbox-modal');
  if (!lightbox) {
    lightbox = document.createElement('div');
    lightbox.id = 'image-lightbox-modal';
    lightbox.className = 'image-lightbox-modal hidden';
    lightbox.innerHTML = `
      <div class="lightbox-overlay"></div>
      <div class="lightbox-container animate-scale-up">
        <div class="lightbox-top-bar">
          <span class="lightbox-title">${escapeHtml(title)}</span>
          <button type="button" class="lightbox-close-btn" id="btn-close-lightbox">&times;</button>
        </div>
        <div class="lightbox-image-wrap">
          <img src="" id="lightbox-full-img" alt="Attached Image" />
        </div>
      </div>
    `;
    document.body.appendChild(lightbox);
    const close = () => lightbox.classList.add('hidden');
    lightbox.querySelector('.lightbox-overlay').onclick = close;
    lightbox.querySelector('#btn-close-lightbox').onclick = close;
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !lightbox.classList.contains('hidden')) {
        e.stopPropagation();
        close();
      }
    });
  }

  const imgEl = lightbox.querySelector('#lightbox-full-img');
  const titleEl = lightbox.querySelector('.lightbox-title');
  if (imgEl) imgEl.src = imgUrl;
  if (titleEl) titleEl.textContent = title;
  lightbox.classList.remove('hidden');
}
