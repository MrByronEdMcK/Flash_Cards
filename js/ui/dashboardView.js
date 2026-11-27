/**
 * Dashboard View
 * Directs students to their Daily review (defaulting to All Decks when no specific focus filter is active),
 * shows streaks with live reset countdown, classes & subjects, stat cards, and 30-day forecast chart.
 */

import { storage } from '../storage.js';
import { isCardDue, getDailyReviewQueue, getDateString } from '../srs.js';
import { CARD_TYPES, getCardCount, getReviewItemsForCard } from '../models.js';
import { escapeHtml, getSubgroupIdsSync, getGroupIcon, getGroupLevelLabel } from '../utils.js';

export async function renderDashboard(container, navigateTo) {
  if (window.__streakTimerInterval) {
    clearInterval(window.__streakTimerInterval);
    window.__streakTimerInterval = null;
  }

  const existingModal = document.getElementById('focus-hierarchy-modal');
  if (existingModal) {
    existingModal.remove();
  }

  const cards = await storage.getCards();
  const groups = await storage.getGroups();
  const settings = await storage.getSettings();
  const reviewLogs = await storage.getReviewLogs();

  const groupMap = new Map(groups.map(g => [g.id, g]));

  // Only keep focused group IDs that actually exist in storage
  const rawFocusedIds = Array.isArray(settings.focusedGroupIds) ? settings.focusedGroupIds : [];
  const focusedGroupIds = rawFocusedIds.filter(id => groupMap.has(id));
  const isFocusActive = focusedGroupIds.length > 0;

  // Determine allowed group IDs when a specific focus filter is active
  let allowedGroupIds = null;
  if (isFocusActive) {
    allowedGroupIds = new Set();
    for (const gid of focusedGroupIds) {
      allowedGroupIds.add(gid);
      const subs = getSubgroupIdsSync(gid, groups);
      subs.forEach(id => allowedGroupIds.add(id));
    }
  }

  // Default to All Decks when no specific focus filter is selected
  const activeCards = isFocusActive
    ? cards.filter(c => c.groupId && allowedGroupIds.has(c.groupId))
    : cards;

  // Expand into individual reviewable items (multi-box occlusion, multi-number cloze, reversible)
  const activeReviewItems = activeCards.flatMap(c => getReviewItemsForCard(c));
  const activeCardIds = new Set(activeCards.map(c => c.id));

  // -------------------------------------------------------------
  // Calculate 30-Day Calendar & Forecast (31 Days: -5 to +25)
  // -------------------------------------------------------------
  const now = new Date();
  const todayStr = getDateString(now);

  const focusedLogs = isFocusActive
    ? (reviewLogs || []).filter(log => activeCardIds.has(log.cardId))
    : (reviewLogs || []);

  const dailyQueue = getDailyReviewQueue(activeReviewItems, settings, focusedLogs, todayStr);

  // Compute counts for Hero & Badges
  const totalCards = activeCards.reduce((sum, c) => sum + getCardCount(c), 0);
  const totalDueCards = dailyQueue.totalDailyCount;
  const masteredOrLearningCount = activeCards.reduce((sum, c) => {
    if (c.type === CARD_TYPES.CLOZE && c.clozeSrs && typeof c.clozeSrs === 'object') {
      const activeCount = Object.values(c.clozeSrs).filter(s => s && (s.state === 'review' || s.state === 'learning' || (s.interval && s.interval > 0) || (s.reps && s.reps > 0))).length;
      if (activeCount > 0) return sum + activeCount;
    }
    if (c.type === CARD_TYPES.IMAGE_OCCLUSION && c.boxSrs && typeof c.boxSrs === 'object') {
      const activeCount = Object.values(c.boxSrs).filter(s => s && (s.state === 'review' || s.state === 'learning' || (s.interval && s.interval > 0) || (s.reps && s.reps > 0))).length;
      if (activeCount > 0) return sum + activeCount;
    }
    if (c.type === CARD_TYPES.REVERSIBLE && c.reversibleSrs && typeof c.reversibleSrs === 'object') {
      const activeCount = Object.values(c.reversibleSrs).filter(s => s && (s.state === 'review' || s.state === 'learning' || (s.interval && s.interval > 0) || (s.reps && s.reps > 0))).length;
      if (activeCount > 0) return sum + activeCount;
    }
    if (c.srs && (c.srs.state === 'review' || c.srs.state === 'learning' || (c.srs.interval && c.srs.interval > 0) || (c.srs.reps && c.srs.reps > 0))) {
      return sum + getCardCount(c);
    }
    return sum;
  }, 0);

  const targetDailyGoal = settings.dailyNewLimit || 20;
  const todayLogs = (reviewLogs || []).filter(log => log.date === todayStr);
  let cardsReviewedToday = 0;
  if (settings.lastActiveDate === todayStr && todayLogs.length > 0) {
    const hasItemIds = todayLogs.some(l => l.reviewItemId);
    if (hasItemIds) {
      cardsReviewedToday = new Set(todayLogs.map(l => l.reviewItemId || l.cardId)).size;
    } else {
      const gradCount = todayLogs.filter(l => (l.oldInterval || 0) === 0 && (l.newInterval || 0) > 0).length;
      const reviewCards = new Set(todayLogs.filter(l => (l.oldInterval || 0) > 0).map(l => l.cardId)).size;
      cardsReviewedToday = Math.max(gradCount + reviewCards, new Set(todayLogs.map(l => l.cardId)).size);
    }
  }
  const progressPercent = Math.min(100, Math.round((cardsReviewedToday / targetDailyGoal) * 100));

  // Root groups (Classes)
  const rootGroups = groups
    .filter(g => !g.parentId)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

  const unlearnedItems = activeReviewItems.filter(item =>
    !item.srs || item.srs.state === 'new' || item.srs.interval === 0
  );

  const todayNewDone = dailyQueue.todayNewDone;
  const todayReviewDone = focusedLogs.filter(log => log.date === todayStr && (log.oldInterval || 0) > 0).length;
  const todayNewRemaining = dailyQueue.todayNewCount;
  const todayReviewRemaining = dailyQueue.todayReviewCount;

  // -------------------------------------------------------------
  // Forward Simulation Engine (Assuming "Good" responses)
  // -------------------------------------------------------------
  let unlearnedQueue = unlearnedItems.slice(todayNewRemaining);
  const simulatedReviewPool = [];

  for (let i = 0; i < todayNewRemaining; i++) {
    simulatedReviewPool.push({
      interval: 1,
      easeFactor: 2.5,
      dueOffset: 1
    });
  }

  const dueTodayItems = activeReviewItems.filter(item =>
    item.srs && item.srs.state !== 'new' && item.srs.interval > 0 && isCardDue(item, todayStr)
  );
  for (const item of dueTodayItems) {
    const oldInterval = item.srs.interval || 1;
    const ease = item.srs.easeFactor || 2.5;
    const nextInterval = oldInterval <= 1 ? 3 : Math.max(oldInterval + 1, Math.round(oldInterval * ease));
    simulatedReviewPool.push({
      interval: nextInterval,
      easeFactor: ease,
      dueOffset: nextInterval
    });
  }

  const futureDueItems = activeReviewItems.filter(item =>
    item.srs && item.srs.state !== 'new' && item.srs.interval > 0 && item.srs.dueDate && item.srs.dueDate > todayStr
  );
  for (const item of futureDueItems) {
    const targetDate = new Date(item.srs.dueDate + 'T00:00:00');
    const todayDate = new Date(todayStr + 'T00:00:00');
    const diffDays = Math.max(1, Math.round((targetDate - todayDate) / (1000 * 60 * 60 * 24)));
    simulatedReviewPool.push({
      interval: item.srs.interval || 1,
      easeFactor: item.srs.easeFactor || 2.5,
      dueOffset: diffDays
    });
  }

  const futureDaysSimulation = {};
  for (let offset = 1; offset <= 25; offset++) {
    const newIntroduced = Math.min(targetDailyGoal, unlearnedQueue.length);
    unlearnedQueue = unlearnedQueue.slice(newIntroduced);

    for (let i = 0; i < newIntroduced; i++) {
      simulatedReviewPool.push({
        interval: 1,
        easeFactor: 2.5,
        dueOffset: offset + 1
      });
    }

    const dueReviews = simulatedReviewPool.filter(r => r.dueOffset === offset);
    const reviewCount = dueReviews.length;

    for (const r of dueReviews) {
      const nextInterval = r.interval <= 1 ? 3 : Math.max(r.interval + 1, Math.round(r.interval * r.easeFactor));
      r.interval = nextInterval;
      r.dueOffset = offset + nextInterval;
    }

    futureDaysSimulation[offset] = {
      newCount: newIntroduced,
      reviewCount
    };
  }

  const daysData = [];
  for (let offset = -5; offset <= 25; offset++) {
    const dateObj = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    const dateStr = getDateString(dateObj);

    let newCount = 0;
    let reviewCount = 0;
    let statusLabel = '';

    if (offset < 0) {
      const dayLogs = focusedLogs.filter(l => l.date === dateStr);
      const dayNewCardIds = new Set(dayLogs.filter(l => (l.oldInterval || 0) === 0).map(l => l.cardId));
      const dayReviewCardIds = new Set(dayLogs.filter(l => (l.oldInterval || 0) > 0).map(l => l.cardId));
      for (const cid of dayNewCardIds) {
        dayReviewCardIds.delete(cid);
      }

      for (const cid of dayNewCardIds) {
        const card = activeCards.find(c => c.id === cid);
        newCount += card ? getCardCount(card) : 1;
      }
      for (const cid of dayReviewCardIds) {
        const card = activeCards.find(c => c.id === cid);
        reviewCount += card ? getCardCount(card) : 1;
      }
      statusLabel = `${Math.abs(offset)} days ago`;
    } else if (offset === 0) {
      newCount = todayNewDone + todayNewRemaining;
      reviewCount = todayReviewDone + todayReviewRemaining;
      statusLabel = 'Today';
    } else {
      const sim = futureDaysSimulation[offset] || { newCount: 0, reviewCount: 0 };
      newCount = sim.newCount;
      reviewCount = sim.reviewCount;
      statusLabel = offset === 1 ? 'Tomorrow' : `In ${offset} days`;
    }

    const dayName = dateObj.toLocaleDateString(undefined, { weekday: 'short' });
    const dayNum = dateObj.getDate();
    const monthName = dateObj.toLocaleDateString(undefined, { month: 'short' });

    daysData.push({
      offset,
      dateStr,
      dateObj,
      dayName,
      dayNum,
      monthName,
      newCount,
      reviewCount,
      totalCount: newCount + reviewCount,
      isPast: offset < 0,
      isToday: offset === 0,
      isFuture: offset > 0,
      statusLabel
    });
  }

  const past5Completed = daysData.filter(d => d.isPast).reduce((s, d) => s + d.totalCount, 0);
  const future25Projected = daysData.filter(d => d.isFuture).reduce((s, d) => s + d.totalCount, 0);
  const dailyAverage = Math.round((future25Projected / 25) * 10) / 10;

  const maxDayCount = Math.max(...daysData.map(d => d.totalCount), 0);
  const dynamicScaleMax = maxDayCount > 0 ? maxDayCount : 1;
  const availableBarHeightPx = 160;

  // -------------------------------------------------------------
  // Focus Summary Display
  // -------------------------------------------------------------
  const focusSummaryHtml = !isFocusActive
    ? `<span class="focus-subtitle">📚 Studying <strong>All Classes &amp; Decks</strong> (${totalCards} total review cards). Filter by specific classes or decks anytime.</span>`
    : `
      <div class="focus-tags">
        ${focusedGroupIds.map(gid => {
          const g = groupMap.get(gid);
          let label = g ? g.name : 'Deck';
          if (g && g.parentId && groupMap.get(g.parentId)) {
            const parent = groupMap.get(g.parentId);
            label = `${parent.name} › ${g.name}`;
          }
          return `
            <span class="focus-tag" title="Focused: ${escapeHtml(label)}">
              🎯 ${escapeHtml(label)}
              <span class="focus-tag-remove" data-remove-id="${gid}" title="Remove from focus">&times;</span>
            </span>
          `;
        }).join('')}
      </div>
    `;

  const focusBadgeLabel = isFocusActive
    ? `Daily Spaced Repetition • 🎯 Focused (${focusedGroupIds.length} ${focusedGroupIds.length === 1 ? 'deck' : 'decks'})`
    : 'Daily Spaced Repetition • All Decks';

  // -------------------------------------------------------------
  // Render Dashboard HTML
  // -------------------------------------------------------------
  container.innerHTML = `
    <div class="dashboard-page animate-fade-in">
      <!-- 1. Top Hero Banner: Daily Review Call to Action -->
      <section class="hero-banner">
        <div class="hero-content">
          <div class="hero-badge">
            <span class="pulse-dot"></span>
            ${focusBadgeLabel}
          </div>
          <h1 class="hero-title">
            ${totalDueCards > 0
              ? `You have <span class="highlight-count">${totalDueCards}</span> cards ready for review today!`
              : `All caught up for today! 🎉`}
          </h1>
          <p class="hero-subtitle">
            ${totalDueCards > 0
              ? 'Reviewing every day locks concepts into your long-term memory using spaced repetition.'
              : 'Great work on your scheduled reviews! You can continue with Endless Practice or explore your decks below.'}
          </p>
          <div class="hero-actions">
            ${totalDueCards > 0 ? `
              <button class="btn btn-primary btn-lg" id="btn-start-daily">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                Start Daily Review (${totalDueCards} due)
              </button>
              <button class="btn btn-outline btn-lg" id="btn-start-endless-all">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18.178 8c5.096 0 5.096 8 0 8-5.095 0-7.133-8-12.739-8-4.585 0-4.585 8 0 8 5.606 0 7.644-8 12.739-8z"></path></svg>
                Endless Practice
              </button>
            ` : `
              <button class="btn btn-primary btn-lg" id="btn-start-endless-all">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18.178 8c5.096 0 5.096 8 0 8-5.095 0-7.133-8-12.739-8-4.585 0-4.585 8 0 8 5.606 0 7.644-8 12.739-8z"></path></svg>
                Endless Practice
              </button>
            `}
            <button class="btn btn-secondary btn-lg" id="btn-new-card-quick">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
              Create New Card
            </button>
          </div>
        </div>

        <!-- Daily Streak & Goal Box with Device Clock Countdown -->
        <div class="hero-stats-card">
          <div class="streak-widget">
            <div class="streak-icon-wrap">
              <span class="streak-fire-emoji">🔥</span>
            </div>
            <div>
              <div class="streak-value">${settings.streak || 1} Day Streak</div>
              <div class="streak-sub">Keep the momentum going!</div>
              <div class="streak-reset-timer" title="Time remaining until daily streak resets">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
                <span>Reset in <strong id="streak-reset-countdown">--h --m --s</strong></span>
              </div>
            </div>
          </div>

          <div class="daily-progress-widget">
            <div class="progress-info-row">
              <span class="progress-label">Today's Goal</span>
              <span class="progress-count">${cardsReviewedToday} / ${targetDailyGoal} cards</span>
            </div>
            <div class="progress-bar-track">
              <div class="progress-bar-fill" style="width: ${progressPercent}%;"></div>
            </div>
            <div class="progress-footer">
              ${progressPercent >= 100
                ? '⭐ Daily goal achieved! Outstanding!'
                : `${Math.max(0, targetDailyGoal - cardsReviewedToday)} more cards to reach your daily goal`}
            </div>
          </div>
        </div>
      </section>

      <!-- 2. Study Focus Filter Bar -->
      <section class="focus-control-bar">
        <div class="focus-control-left">
          <span class="focus-icon-target">🎯</span>
          <div class="focus-info">
            <span class="focus-title">Study Focus Filter</span>
            ${focusSummaryHtml}
          </div>
        </div>
        <div class="focus-control-actions">
          <button class="btn btn-secondary btn-sm" id="btn-open-focus-modal">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="22" y1="12" x2="18" y2="12"></line><line x1="6" y1="12" x2="2" y2="12"></line><line x1="12" y1="6" x2="12" y2="2"></line><line x1="12" y1="22" x2="12" y2="18"></line></svg>
            ${isFocusActive ? '🎯 Change Focus' : '🎯 Filter by Deck'}
          </button>
          ${isFocusActive ? `
            <button class="btn btn-ghost btn-sm" id="btn-clear-focus" title="Clear focus filter and include all decks">
              Study All Decks
            </button>
          ` : ''}
        </div>
      </section>

      <!-- 3. Your Classes & Subjects -->
      <section class="dashboard-section">
        <div class="section-header">
          <div>
            <h2 class="section-title">Your Classes &amp; Decks</h2>
            <p class="section-subtitle">Launch a study session for any class, or click "🎯 Focus" to filter your daily review.</p>
          </div>
          <button class="btn btn-outline btn-sm" id="btn-view-all-decks">
            Manage Folders &amp; Decks &rarr;
          </button>
        </div>

        <div class="classes-grid">
          ${rootGroups.map(group => {
            const childGroups = groups.filter(g => g.parentId === group.id);
            const allSubIds = getSubgroupIdsSync(group.id, groups);

            const isWholeClassFocused = focusedGroupIds.includes(group.id);
            const focusedChildren = childGroups.filter(child => {
              if (focusedGroupIds.includes(child.id)) return true;
              const childSubs = getSubgroupIdsSync(child.id, groups);
              return Array.from(childSubs).some(sid => focusedGroupIds.includes(sid));
            });
            const isPartialFocus = !isWholeClassFocused && focusedChildren.length > 0;

            const focusedChildIds = new Set(focusedChildren.flatMap(c => [c.id, ...Array.from(getSubgroupIdsSync(c.id, groups))]));
            const cardsForClassReview = isPartialFocus
              ? cards.filter(c => c.groupId && focusedChildIds.has(c.groupId))
              : cards.filter(c => c.groupId === group.id || allSubIds.has(c.groupId));

            const classReviewItems = cardsForClassReview.flatMap(c => getReviewItemsForCard(c));
            const classDailyQueue = getDailyReviewQueue(classReviewItems, settings, reviewLogs, todayStr);
            const totalInClass = cards.filter(c => c.groupId === group.id || allSubIds.has(c.groupId)).reduce((sum, c) => sum + getCardCount(c), 0);
            const dueInClass = classDailyQueue.totalDailyCount;

            const iconEmoji = getGroupIcon(group, childGroups.length > 0);
            return `
              <div class="class-card ${isWholeClassFocused || isPartialFocus ? 'is-focused' : ''}" style="border-top-color: ${group.color || '#c05638'};">
                <div class="class-card-header">
                  <div class="class-name-wrap">
                    <span class="group-icon-badge" style="background: ${group.color}20; color: ${group.color};">
                      ${iconEmoji}
                    </span>
                    <h3 class="class-name">${escapeHtml(group.name)}</h3>
                  </div>
                  <span class="badge ${dueInClass > 0 ? 'badge-due' : 'badge-neutral'}">
                    ${dueInClass > 0 ? `${dueInClass} Due` : 'Caught up'}
                  </span>
                </div>

                <div class="class-card-meta">
                  <span>${totalInClass} cards</span>
                  <span>•</span>
                  <span>${childGroups.length} ${childGroups.length === 1 ? 'subfolder' : 'subfolders'}</span>
                  ${isWholeClassFocused ? `<span>• <strong style="color: var(--primary);">🎯 In Focus</strong></span>` : ''}
                  ${isPartialFocus ? `<span>• <strong style="color: var(--primary);">🎯 ${focusedChildren.length} of ${childGroups.length} Focused</strong></span>` : ''}
                </div>

                <div class="class-card-actions">
                  <button class="btn btn-primary btn-sm btn-class-daily" data-group-id="${group.id}" data-partial-focus="${isPartialFocus ? Array.from(focusedChildIds).join(',') : ''}">
                    Daily (${dueInClass})
                  </button>
                  <button class="btn btn-outline btn-sm btn-class-endless" data-group-id="${group.id}" data-partial-focus="${isPartialFocus ? Array.from(focusedChildIds).join(',') : ''}" title="Endless Practice">
                    Practice
                  </button>
                  <button class="btn ${isWholeClassFocused || isPartialFocus ? 'btn-focused' : 'btn-outline'} btn-sm btn-class-focus-toggle" data-group-id="${group.id}" title="${isWholeClassFocused ? 'Remove focus from class' : 'Focus this class'}">
                    ${isWholeClassFocused ? '✓ Focused' : (isPartialFocus ? `🎯 Focused (${focusedChildren.length})` : '🎯 Focus')}
                  </button>
                  <button class="btn btn-ghost btn-sm btn-class-open" data-group-id="${group.id}" title="Open Folder in Deck Manager">
                    Open &rarr;
                  </button>
                </div>

                ${childGroups.length > 0 ? `
                  <div class="class-card-headers-wrapper">
                    <button type="button" class="btn-toggle-class-headers" data-target="headers-list-${group.id}">
                      <span>Decks &amp; Units (${childGroups.length})</span>
                      <span class="chevron">▾</span>
                    </button>
                    <div class="class-card-headers-list hidden" id="headers-list-${group.id}">
                      ${childGroups.map(child => {
                        const isChildFocused = focusedGroupIds.includes(child.id);
                        const childSubs = getSubgroupIdsSync(child.id, groups);
                        const childCardsCount = cards.filter(c => c.groupId === child.id || childSubs.has(c.groupId)).length;
                        return `
                          <div class="class-header-item ${isChildFocused ? 'is-focused' : ''}">
                            <div class="class-header-item-left">
                              <span style="font-size: 0.95rem; line-height: 1;">${getGroupIcon(child, childSubs.size > 0)}</span>
                              <span class="class-header-name" title="${escapeHtml(child.name)}">${escapeHtml(child.name)}</span>
                              <span class="class-header-count">${childCardsCount} cards</span>
                            </div>
                            <button type="button" class="btn ${isChildFocused ? 'btn-focused' : 'btn-outline'} btn-xs btn-header-focus-toggle" data-header-id="${child.id}" data-parent-id="${group.id}" title="${isChildFocused ? 'Remove focus from this deck' : 'Focus this deck'}">
                              ${isChildFocused ? '✓ Focused' : '🎯 Focus'}
                            </button>
                          </div>
                        `;
                      }).join('')}
                    </div>
                  </div>
                ` : ''}
              </div>
            `;
          }).join('')}

          <div class="class-card class-card-add" id="btn-add-new-class">
            <div class="add-class-inner">
              <div class="add-icon">+</div>
              <div class="add-text">Add New Class / Subject</div>
            </div>
          </div>
        </div>
      </section>

      <!-- 4. Stat Badges Row -->
      <section class="stats-overview-grid">
        <div class="stat-card">
          <div class="stat-icon stat-icon-blue">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="7" width="20" height="14" rx="2" ry="2"></rect><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"></path></svg>
          </div>
          <div class="stat-info">
            <div class="stat-number">${totalCards}</div>
            <div class="stat-title">${isFocusActive ? 'Cards in Focus' : 'Total Active Cards'}</div>
          </div>
        </div>

        <div class="stat-card">
          <div class="stat-icon stat-icon-orange">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
          </div>
          <div class="stat-info">
            <div class="stat-number">${totalDueCards}</div>
            <div class="stat-title">Due for Review Today</div>
          </div>
        </div>

        <div class="stat-card">
          <div class="stat-icon stat-icon-green">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>
          </div>
          <div class="stat-info">
            <div class="stat-number">${masteredOrLearningCount}</div>
            <div class="stat-title">Mastered / Learning</div>
          </div>
        </div>

        <div class="stat-card">
          <div class="stat-icon stat-icon-purple">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path></svg>
          </div>
          <div class="stat-info">
            <div class="stat-number">${rootGroups.length}</div>
            <div class="stat-title">Active Classes</div>
          </div>
        </div>
      </section>

      <!-- 5. 30-Day Study Calendar & Forecast -->
      <section class="forecast-calendar-section">
        <div id="forecast-floating-tooltip" class="forecast-floating-tooltip" style="display: none;"></div>

        <div class="forecast-header">
          <div class="forecast-title-wrap">
            <h2>30-Day Study Calendar &amp; Forecast</h2>
            <p>Spaced repetition schedule across the last 5 days, today, and the next 25 days (${isFocusActive ? 'filtered to focused decks' : 'all decks'}).</p>
          </div>
          <div class="forecast-legend">
            <div class="legend-item">
              <span class="legend-swatch swatch-new"></span>
              <span>New Cards</span>
            </div>
            <div class="legend-item">
              <span class="legend-swatch swatch-review"></span>
              <span>Reviews</span>
            </div>
          </div>
        </div>

        <!-- Summary Metrics Row -->
        <div class="forecast-metrics-row">
          <div class="forecast-metric-item">
            <span class="forecast-metric-val">${past5Completed}</span>
            <span class="forecast-metric-lbl">Past 5 Days Completed</span>
          </div>
          <div class="forecast-metric-item">
            <span class="forecast-metric-val" style="color: var(--primary);">
              ${totalDueCards}
            </span>
            <span class="forecast-metric-lbl">Ready for Review Today</span>
          </div>
          <div class="forecast-metric-item">
            <span class="forecast-metric-val">${future25Projected}</span>
            <span class="forecast-metric-lbl">Next 25 Days Projected</span>
          </div>
          <div class="forecast-metric-item">
            <span class="forecast-metric-val">${dailyAverage}</span>
            <span class="forecast-metric-lbl">Daily Average</span>
          </div>
        </div>

        <!-- Stacked Bar Chart with 31-Column CSS Grid -->
        <div class="chart-scroll-wrapper">
          <div class="forecast-chart-container">
            <div class="chart-zones-header">
              <div class="zone-past">Last 5 Days</div>
              <div class="zone-today">
                <span class="zone-today-badge">Today</span>
              </div>
              <div class="zone-future">Next 25 Days</div>
            </div>

            <div class="chart-bars-track">
              <div class="chart-grid-line" style="bottom: 33%;"></div>
              <div class="chart-grid-line" style="bottom: 66%;"></div>

              ${daysData.map(d => {
                const totalH = d.totalCount > 0
                  ? Math.max(16, Math.round((d.totalCount / dynamicScaleMax) * availableBarHeightPx))
                  : 4;
                const reviewH = d.totalCount > 0
                  ? Math.round((d.reviewCount / d.totalCount) * totalH)
                  : 0;
                const newH = d.totalCount > 0
                  ? (totalH - reviewH)
                  : 0;

                const colClass = d.isToday ? 'chart-day-col col-today' : (d.isPast ? 'chart-day-col col-past' : 'chart-day-col');

                return `
                  <div class="${colClass}"
                    data-day-name="${escapeHtml(d.dayName)}"
                    data-month="${escapeHtml(d.monthName)}"
                    data-day-num="${d.dayNum}"
                    data-status="${escapeHtml(d.statusLabel)}"
                    data-new="${d.newCount}"
                    data-review="${d.reviewCount}"
                    data-total="${d.totalCount}"
                    data-is-today="${d.isToday ? 'true' : 'false'}"
                    tabindex="0"
                    aria-label="${escapeHtml(d.dayName)}, ${escapeHtml(d.monthName)} ${d.dayNum}: ${d.newCount} new, ${d.reviewCount} reviews, ${d.totalCount} total"
                  >
                    ${d.totalCount > 0 ? `<span class="bar-count-badge">${d.totalCount}</span>` : ''}

                    <div class="stacked-bar-wrapper" style="height: ${totalH}px;">
                      <div class="bar-segment bar-segment-review" style="height: ${reviewH}px;"></div>
                      <div class="bar-segment bar-segment-new" style="height: ${newH}px;"></div>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>

            <div class="chart-axis-labels">
              ${daysData.map(d => `
                <div class="axis-day-label ${d.isToday ? 'label-today' : ''}" title="${d.monthName} ${d.dayNum} (${d.statusLabel})">
                  ${d.dayNum}
                </div>
              `).join('')}
            </div>
          </div>
        </div>
      </section>
    </div>
  `;

  // -------------------------------------------------------------
  // Dynamic Floating Tooltip for Forecast Chart
  // -------------------------------------------------------------
  const forecastSection = container.querySelector('.forecast-calendar-section');
  const floatingTooltip = container.querySelector('#forecast-floating-tooltip');
  const dayCols = container.querySelectorAll('.chart-day-col');

  if (forecastSection && floatingTooltip && dayCols.length > 0) {
    dayCols.forEach(col => {
      const showTooltip = () => {
        const dayName = col.dataset.dayName || '';
        const month = col.dataset.month || '';
        const dayNum = col.dataset.dayNum || '';
        const status = col.dataset.status || '';
        const newCount = col.dataset.new || '0';
        const reviewCount = col.dataset.review || '0';
        const totalCount = col.dataset.total || '0';
        const isToday = col.dataset.isToday === 'true';

        col.classList.add('is-hovered');

        floatingTooltip.innerHTML = `
          <div class="chart-tooltip-header">
            <span class="tooltip-date-title">${dayName}, ${month} ${dayNum}</span>
            <span class="tooltip-badge ${isToday ? 'tooltip-badge-today' : ''}">${status}</span>
          </div>
          <div class="chart-tooltip-body">
            <div class="chart-tooltip-row row-new">
              <span class="tooltip-label">
                <span class="tooltip-dot swatch-new"></span>
                New Cards:
              </span>
              <strong class="tooltip-val">${newCount}</strong>
            </div>
            <div class="chart-tooltip-row row-review">
              <span class="tooltip-label">
                <span class="tooltip-dot swatch-review"></span>
                Reviews:
              </span>
              <strong class="tooltip-val">${reviewCount}</strong>
            </div>
            <div class="chart-tooltip-divider"></div>
            <div class="chart-tooltip-row row-total">
              <span class="tooltip-label">Total Cards:</span>
              <strong class="tooltip-val-total">${totalCount}</strong>
            </div>
          </div>
        `;

        floatingTooltip.style.display = 'block';

        const colRect = col.getBoundingClientRect();
        const sectionRect = forecastSection.getBoundingClientRect();

        const tooltipW = floatingTooltip.offsetWidth || 180;
        const tooltipH = floatingTooltip.offsetHeight || 100;

        let left = (colRect.left - sectionRect.left) + (colRect.width / 2);
        let top = (colRect.top - sectionRect.top) - tooltipH - 12;

        if (top < 10) {
          top = (colRect.top - sectionRect.top) + 24;
        }

        const minLeft = (tooltipW / 2) + 12;
        const maxLeft = sectionRect.width - (tooltipW / 2) - 12;
        left = Math.max(minLeft, Math.min(maxLeft, left));

        floatingTooltip.style.left = `${left}px`;
        floatingTooltip.style.top = `${top}px`;
      };

      const hideTooltip = () => {
        col.classList.remove('is-hovered');
        floatingTooltip.style.display = 'none';
      };

      col.addEventListener('mouseenter', showTooltip);
      col.addEventListener('mouseleave', hideTooltip);
      col.addEventListener('focus', showTooltip);
      col.addEventListener('blur', hideTooltip);
    });
  }

  // -------------------------------------------------------------
  // Live Streak Countdown Timer
  // -------------------------------------------------------------
  function updateStreakTimer() {
    const countdownEl = container.querySelector('#streak-reset-countdown');
    if (!countdownEl) return;
    const currentNow = new Date();
    const midnight = new Date(currentNow.getFullYear(), currentNow.getMonth(), currentNow.getDate() + 1, 0, 0, 0, 0);
    const diffMs = midnight - currentNow;
    if (diffMs <= 0) {
      countdownEl.textContent = '0h 00m 00s';
      return;
    }
    const hours = Math.floor(diffMs / (1000 * 60 * 60));
    const minutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
    const seconds = Math.floor((diffMs % (1000 * 60)) / 1000);
    countdownEl.textContent = `${hours}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
  }

  updateStreakTimer();
  window.__streakTimerInterval = setInterval(updateStreakTimer, 1000);

  // -------------------------------------------------------------
  // Study Focus Selection Modal
  // -------------------------------------------------------------
  const modalEl = document.createElement('div');
  modalEl.id = 'focus-hierarchy-modal';
  modalEl.className = 'modal-backdrop hidden';
  modalEl.innerHTML = `
    <div class="modal-window animate-scale-up focus-modal-window">
      <div class="modal-header focus-modal-header">
        <div style="display: flex; align-items: center; gap: 0.75rem;">
          <span style="font-size: 1.5rem; line-height: 1;">🎯</span>
          <div>
            <h3 style="font-family: var(--font-display); font-size: 1.15rem; font-weight: 700; margin: 0; color: var(--text-main);">Filter Daily Review by Class or Deck</h3>
            <p style="font-size: 0.8rem; color: var(--text-muted); margin: 0.2rem 0 0 0;">Select specific classes, units, or decks to focus on. Leave all unchecked to study All Decks.</p>
          </div>
        </div>
        <button class="btn-close" id="btn-close-focus-modal" title="Close dialog">&times;</button>
      </div>

      <div class="modal-body focus-modal-body">
        <div style="margin-bottom: 0.75rem;">
          <input type="text" class="form-input form-input-sm" id="input-focus-search" placeholder="🔍 Search classes, units, or decks..." style="width: 100%; font-size: 0.82rem; padding: 0.45rem 0.75rem;" />
        </div>

        <div class="focus-modal-toolbar">
          <span class="focus-selection-count" id="focus-selection-count">0 items selected</span>
          <div class="focus-toolbar-actions">
            <button type="button" class="btn btn-ghost btn-xs" id="btn-modal-expand-all">Expand All</button>
            <button type="button" class="btn btn-ghost btn-xs" id="btn-modal-collapse-all">Collapse All</button>
            <button type="button" class="btn btn-ghost btn-xs" id="btn-modal-select-all">Select All</button>
            <button type="button" class="btn btn-ghost btn-xs" id="btn-modal-clear-all">Clear (All Decks)</button>
          </div>
        </div>

        <div class="focus-tree-container" id="focus-tree-list"></div>
      </div>

      <div class="modal-footer focus-modal-footer">
        <button type="button" class="btn btn-secondary" id="btn-modal-cancel">Cancel</button>
        <button type="button" class="btn btn-primary" id="btn-modal-apply">Apply Filter</button>
      </div>
    </div>
  `;
  document.body.appendChild(modalEl);

  const focusTreeList = modalEl.querySelector('#focus-tree-list');
  const focusSelectionCount = modalEl.querySelector('#focus-selection-count');
  const collapsedGroupIds = new Set();

  function updateModalSelectionCount() {
    if (!focusSelectionCount || !focusTreeList) return;
    const checkedBoxes = focusTreeList.querySelectorAll('.focus-tree-item-checkbox:checked');
    const count = checkedBoxes.length;
    focusSelectionCount.textContent = count === 0
      ? '0 selected (Studying All Decks)'
      : `${count} ${count === 1 ? 'deck' : 'decks'} selected`;
  }

  function buildTreeItemRows(parentId, depth = 1) {
    const children = groups.filter(g => g.parentId === parentId);
    const result = [];
    for (const child of children) {
      const subIds = getSubgroupIdsSync(child.id, groups);
      const cardCount = cards.filter(c => c.groupId === child.id || subIds.has(c.groupId)).length;
      const hasChildren = groups.some(g => g.parentId === child.id);

      const levelLabel = getGroupLevelLabel(child.type || (depth === 1 ? 'unit' : 'lesson'));
      const icon = getGroupIcon(child, hasChildren);

      result.push({
        id: child.id,
        name: child.name,
        icon,
        level: depth === 1 ? 'unit' : 'lesson',
        depth,
        levelLabel,
        cardCount,
        hasChildren,
        parentId: child.parentId
      });

      if (hasChildren) {
        result.push(...buildTreeItemRows(child.id, depth + 1));
      }
    }
    return result;
  }

  function renderHierarchyTree(checkedIdsSet) {
    if (!focusTreeList) return;
    const roots = groups.filter(g => !g.parentId);
    const items = [];

    for (const root of roots) {
      const subIds = getSubgroupIdsSync(root.id, groups);
      const totalClassCards = cards.filter(c => c.groupId === root.id || subIds.has(c.groupId)).length;
      const hasChildren = groups.some(g => g.parentId === root.id);

      items.push({
        id: root.id,
        name: root.name,
        icon: getGroupIcon(root, hasChildren),
        level: 'class',
        depth: 0,
        levelLabel: 'Class',
        cardCount: totalClassCards,
        hasChildren,
        parentId: null
      });

      items.push(...buildTreeItemRows(root.id, 1));
    }

    const knownIds = new Set(items.map(i => i.id));
    const orphans = groups.filter(g => !knownIds.has(g.id));
    for (const orph of orphans) {
      items.push({
        id: orph.id,
        name: orph.name,
        icon: '📁',
        level: 'lesson',
        depth: 0,
        levelLabel: 'Deck',
        cardCount: cards.filter(c => c.groupId === orph.id).length,
        hasChildren: false,
        parentId: null
      });
    }

    focusTreeList.innerHTML = items.map(item => {
      const isChecked = checkedIdsSet.has(item.id);
      const isCollapsed = collapsedGroupIds.has(item.id);
      const paddingLeftRem = item.depth === 0 ? 0.75 : (item.depth * 1.6 + 0.75);

      return `
        <div class="focus-tree-item level-${item.level} ${isChecked ? 'is-checked' : ''}"
             data-group-id="${item.id}"
             data-parent-id="${item.parentId || ''}"
             data-depth="${item.depth}"
             style="padding-left: ${paddingLeftRem}rem;">
          <div class="focus-tree-item-left">
            <button type="button" class="focus-tree-expand-btn ${item.hasChildren ? '' : 'invisible'} ${isCollapsed ? 'is-collapsed' : ''}" data-toggle-id="${item.id}" title="${isCollapsed ? 'Expand' : 'Collapse'}">
              ▾
            </button>
            <input type="checkbox" class="focus-tree-item-checkbox" value="${item.id}" data-parent-id="${item.parentId || ''}" data-depth="${item.depth}" ${isChecked ? 'checked' : ''} />
            <span style="font-size: 1.1rem; line-height: 1;">${item.icon}</span>
            <span class="focus-item-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</span>
            <span class="focus-level-badge badge-${item.level}-lvl">${item.levelLabel}</span>
          </div>
          <span class="focus-tree-item-count">${item.cardCount} cards</span>
        </div>
      `;
    }).join('');

    _applyCollapseState();
    updateModalSelectionCount();
    _wireHierarchyTreeEvents();
  }

  function _applyCollapseState() {
    const allRows = focusTreeList.querySelectorAll('.focus-tree-item');
    allRows.forEach(row => {
      const parentId = row.dataset.parentId;
      if (!parentId) {
        row.style.display = 'flex';
        return;
      }
      let isHidden = false;
      let currParentId = parentId;
      while (currParentId) {
        if (collapsedGroupIds.has(currParentId)) {
          isHidden = true;
          break;
        }
        const parentRow = focusTreeList.querySelector(`.focus-tree-item[data-group-id="${currParentId}"]`);
        currParentId = parentRow ? parentRow.dataset.parentId : null;
      }
      row.style.display = isHidden ? 'none' : 'flex';
    });
  }

  function _wireHierarchyTreeEvents() {
    focusTreeList.querySelectorAll('.focus-tree-expand-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const gid = btn.dataset.toggleId;
        if (collapsedGroupIds.has(gid)) {
          collapsedGroupIds.delete(gid);
        } else {
          collapsedGroupIds.add(gid);
        }
        btn.classList.toggle('is-collapsed', collapsedGroupIds.has(gid));
        _applyCollapseState();
      });
    });

    const checkboxes = focusTreeList.querySelectorAll('.focus-tree-item-checkbox');

    function syncParentChild(changedCb) {
      const gId = changedCb.value;
      const isChecked = changedCb.checked;
      const row = changedCb.closest('.focus-tree-item');
      if (row) row.classList.toggle('is-checked', isChecked);

      const descendantIds = getSubgroupIdsSync(gId, groups);
      if (descendantIds.size > 0) {
        checkboxes.forEach(cb => {
          if (descendantIds.has(cb.value)) {
            cb.checked = isChecked;
            cb.closest('.focus-tree-item')?.classList.toggle('is-checked', isChecked);
          }
        });
      }

      const parentId = changedCb.dataset.parentId;
      if (parentId) {
        const parentCb = focusTreeList.querySelector(`.focus-tree-item-checkbox[value="${parentId}"]`);
        if (parentCb) {
          const siblingCbs = focusTreeList.querySelectorAll(`.focus-tree-item-checkbox[data-parent-id="${parentId}"]`);
          const allSiblingsChecked = Array.from(siblingCbs).every(s => s.checked);

          if (isChecked) {
            parentCb.checked = allSiblingsChecked;
            parentCb.closest('.focus-tree-item')?.classList.toggle('is-checked', allSiblingsChecked);
          } else {
            parentCb.checked = false;
            parentCb.closest('.focus-tree-item')?.classList.remove('is-checked');
          }
        }
      }

      updateModalSelectionCount();
    }

    checkboxes.forEach(cb => {
      cb.addEventListener('change', () => syncParentChild(cb));
    });

    focusTreeList.querySelectorAll('.focus-tree-item').forEach(row => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('.focus-tree-expand-btn') || e.target.closest('.focus-tree-item-checkbox')) return;
        const cb = row.querySelector('.focus-tree-item-checkbox');
        if (cb) {
          cb.checked = !cb.checked;
          syncParentChild(cb);
        }
      });
    });
  }

  function openFocusModal() {
    const checkedSet = new Set(focusedGroupIds);
    renderHierarchyTree(checkedSet);
    modalEl.classList.remove('hidden');
  }

  function closeFocusModal() {
    modalEl.classList.add('hidden');
  }

  modalEl.querySelector('#btn-close-focus-modal')?.addEventListener('click', closeFocusModal);
  modalEl.querySelector('#btn-modal-cancel')?.addEventListener('click', closeFocusModal);
  modalEl.addEventListener('click', (e) => {
    if (e.target === modalEl) closeFocusModal();
  });

  modalEl.querySelector('#btn-modal-expand-all')?.addEventListener('click', () => {
    collapsedGroupIds.clear();
    focusTreeList.querySelectorAll('.focus-tree-expand-btn').forEach(b => b.classList.remove('is-collapsed'));
    _applyCollapseState();
  });

  modalEl.querySelector('#btn-modal-collapse-all')?.addEventListener('click', () => {
    const roots = groups.filter(g => !g.parentId);
    roots.forEach(r => collapsedGroupIds.add(r.id));
    focusTreeList.querySelectorAll('.focus-tree-expand-btn').forEach(b => b.classList.add('is-collapsed'));
    _applyCollapseState();
  });

  modalEl.querySelector('#btn-modal-clear-all')?.addEventListener('click', () => {
    focusTreeList.querySelectorAll('.focus-tree-item-checkbox').forEach(cb => {
      cb.checked = false;
      cb.closest('.focus-tree-item')?.classList.remove('is-checked');
    });
    updateModalSelectionCount();
  });

  modalEl.querySelector('#btn-modal-select-all')?.addEventListener('click', () => {
    focusTreeList.querySelectorAll('.focus-tree-item-checkbox').forEach(cb => {
      cb.checked = true;
      cb.closest('.focus-tree-item')?.classList.add('is-checked');
    });
    updateModalSelectionCount();
  });

  const inputSearch = modalEl.querySelector('#input-focus-search');
  if (inputSearch) {
    inputSearch.addEventListener('input', () => {
      const term = inputSearch.value.trim().toLowerCase();
      const allRows = focusTreeList.querySelectorAll('.focus-tree-item');
      if (!term) {
        _applyCollapseState();
        return;
      }
      allRows.forEach(row => {
        const name = (row.querySelector('.focus-item-name')?.textContent || '').toLowerCase();
        row.style.display = name.includes(term) ? 'flex' : 'none';
      });
    });
  }

  modalEl.querySelector('#btn-modal-apply')?.addEventListener('click', async () => {
    const checkedBoxes = focusTreeList.querySelectorAll('.focus-tree-item-checkbox:checked');
    const selectedIds = Array.from(checkedBoxes).map(cb => cb.value);
    settings.focusedGroupIds = selectedIds;
    await storage.saveSettings(settings);
    closeFocusModal();
    renderDashboard(container, navigateTo);
  });

  container.querySelector('#btn-open-focus-modal')?.addEventListener('click', openFocusModal);

  // -------------------------------------------------------------
  // Dashboard Action Handlers
  // -------------------------------------------------------------
  const btnStartDaily = container.querySelector('#btn-start-daily');
  if (btnStartDaily) {
    btnStartDaily.addEventListener('click', () => {
      navigateTo('study', { mode: 'daily', focusedGroupIds: isFocusActive ? focusedGroupIds : null });
    });
  }

  const btnStartEndlessAll = container.querySelector('#btn-start-endless-all');
  if (btnStartEndlessAll) {
    btnStartEndlessAll.addEventListener('click', () => {
      navigateTo('study', { mode: 'endless', focusedGroupIds: isFocusActive ? focusedGroupIds : null });
    });
  }

  const btnNewCardQuick = container.querySelector('#btn-new-card-quick');
  if (btnNewCardQuick) {
    btnNewCardQuick.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('open-card-editor', { detail: {} }));
    });
  }

  const btnViewAllDecks = container.querySelector('#btn-view-all-decks');
  if (btnViewAllDecks) {
    btnViewAllDecks.addEventListener('click', () => {
      navigateTo('decks');
    });
  }

  const btnAddNewClass = container.querySelector('#btn-add-new-class');
  if (btnAddNewClass) {
    btnAddNewClass.addEventListener('click', () => {
      window.dispatchEvent(new CustomEvent('open-group-modal', { detail: { parentId: null } }));
    });
  }

  container.querySelectorAll('.focus-tag-remove').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const removeId = btn.dataset.removeId;
      const updated = focusedGroupIds.filter(id => id !== removeId);
      settings.focusedGroupIds = updated;
      await storage.saveSettings(settings);
      renderDashboard(container, navigateTo);
    });
  });

  const btnClearFocus = container.querySelector('#btn-clear-focus');
  if (btnClearFocus) {
    btnClearFocus.addEventListener('click', async () => {
      settings.focusedGroupIds = [];
      await storage.saveSettings(settings);
      renderDashboard(container, navigateTo);
    });
  }

  container.querySelectorAll('.btn-class-focus-toggle').forEach(btn => {
    btn.addEventListener('click', async () => {
      const gId = btn.dataset.groupId;
      const childSubs = getSubgroupIdsSync(gId, groups);
      let updated;
      if (focusedGroupIds.includes(gId)) {
        updated = focusedGroupIds.filter(id => id !== gId && !childSubs.has(id));
      } else {
        updated = focusedGroupIds.filter(id => !childSubs.has(id));
        updated.push(gId);
      }
      settings.focusedGroupIds = updated;
      await storage.saveSettings(settings);
      renderDashboard(container, navigateTo);
    });
  });

  container.querySelectorAll('.btn-toggle-class-headers').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const targetId = btn.dataset.target;
      const list = container.querySelector(`#${targetId}`);
      if (list) {
        list.classList.toggle('hidden');
        btn.classList.toggle('active', !list.classList.contains('hidden'));
      }
    });
  });

  container.querySelectorAll('.btn-header-focus-toggle').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const hId = btn.dataset.headerId;
      const parentId = btn.dataset.parentId;
      let updated;
      if (focusedGroupIds.includes(hId)) {
        updated = focusedGroupIds.filter(id => id !== hId);
      } else {
        updated = focusedGroupIds.filter(id => id !== parentId);
        updated.push(hId);
      }
      settings.focusedGroupIds = updated;
      await storage.saveSettings(settings);
      renderDashboard(container, navigateTo);
    });
  });

  container.querySelectorAll('.btn-class-daily').forEach(btn => {
    btn.addEventListener('click', () => {
      const partialFocus = btn.dataset.partialFocus;
      if (partialFocus) {
        const focusedIds = partialFocus.split(',').filter(Boolean);
        navigateTo('study', { mode: 'daily', focusedGroupIds: focusedIds });
      } else {
        navigateTo('study', { mode: 'daily', groupId: btn.dataset.groupId, includeSubgroups: true });
      }
    });
  });

  container.querySelectorAll('.btn-class-endless').forEach(btn => {
    btn.addEventListener('click', () => {
      const partialFocus = btn.dataset.partialFocus;
      if (partialFocus) {
        const focusedIds = partialFocus.split(',').filter(Boolean);
        navigateTo('study', { mode: 'endless', focusedGroupIds: focusedIds });
      } else {
        navigateTo('study', { mode: 'endless', groupId: btn.dataset.groupId, includeSubgroups: true });
      }
    });
  });

  container.querySelectorAll('.btn-class-open').forEach(btn => {
    btn.addEventListener('click', () => {
      navigateTo('decks', { focusGroupId: btn.dataset.groupId });
    });
  });
}
