import { JampollsApi, resolveBaseUrl } from './api.js';
import { EmbedSSE } from './sse.js';
import { renderLoading, renderError, renderPoll } from './renderer.js';

const CACHE_PREFIX = 'jampolls_embed_';

export class PollWidget {
  constructor(embedKey, container, opts) {
    this.embedKey = embedKey;
    this.container = container;
    this.opts = opts || {};
    this.api = new JampollsApi(resolveBaseUrl(this.opts));
    this.toolType = 'poll';
    this.data = null;
    this.votedOptionIds = new Set();
    this.pendingOptionIds = new Set();
    this.submitting = false;
    this.feedback = null;
    this.isStale = false;
    this.lastFetchedAt = null;
    this._destroyed = false;
    this._isHorizontal = false;
    this._ro = null;
    this._sse = null;
  }

  _cacheKey() { return `${CACHE_PREFIX}${this.embedKey}`; }

  _saveCache() {
    if (!this.data) return;
    try {
      localStorage.setItem(this._cacheKey(), JSON.stringify({
        data: this.data,
        lastFetchedAt: new Date().toISOString(),
      }));
    } catch {}
  }

  _loadCache() {
    try {
      const raw = localStorage.getItem(this._cacheKey());
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  }

  _applySsePayload(payload) {
    if (!this.data || payload.tool !== 'poll') return;
    const pd = this.data.poll_data || {};
    const updatedOptions = (pd.options || []).map(opt => {
      const hit = (payload.options || []).find(o => Number(o.id) === Number(opt.id));
      return hit ? { ...opt, votes_count: hit.votes_count, percentage: hit.percentage } : opt;
    });
    this.data = {
      ...this.data,
      poll_data: {
        ...pd,
        question: payload.question ?? pd.question,
        votes_count: payload.total_votes ?? pd.votes_count,
        is_active: payload.status === 'active',
        allow_multiple_votes: payload.settings?.allow_multiple_votes ?? pd.allow_multiple_votes,
        can_change_vote: payload.settings?.can_change_vote ?? pd.can_change_vote,
        allow_anonymous: payload.settings?.allow_anonymous ?? pd.allow_anonymous,
        options: updatedOptions,
      },
      embed_settings: {
        ...this.data.embed_settings,
        show_results: payload.settings?.show_results ?? this.data.embed_settings?.show_results,
      },
    };
    this.isStale = false;
    this.lastFetchedAt = null;
    this._saveCache();
  }

  _handleSseEvent(event, payload) {
    if (this._destroyed) return;
    if (event === 'tool_type_changed') {
      this.opts.onToolSwitch?.(payload);
      return;
    }
    if (event === 'poll.update' || (event === 'snapshot' && payload.tool === 'poll')) {
      this._applySsePayload(payload);
      this._render();
    }
  }

  _startSSE() {
    if (this._sse || this._destroyed) return;
    const streamUrl = `${this.api.baseUrl}/api/v1/widgets/${encodeURIComponent(this.embedKey)}/stream/`;
    this._sse = new EmbedSSE(streamUrl, {
      currentToolType: this.toolType,
      onEvent: (event, payload) => this._handleSseEvent(event, payload),
      onStale: () => {
        if (this._destroyed || !this.isStale) return;
        const cached = this._loadCache();
        if (cached) {
          this.lastFetchedAt = cached.lastFetchedAt;
          this._render();
        }
      },
    });
    this._sse.start();
  }

  /**
   * opts.layout (host page) overrides embed_settings.layout (dashboard
   * default) overrides 'auto' — the same precedence opts.theme already has
   * over embed_settings.theme.
   */
  _effectiveLayout() {
    return this.opts.layout || this.data?.embed_settings?.layout || 'auto';
  }

  _getLayoutClass() {
    const layout = this._effectiveLayout();
    if (layout === 'horizontal') return 'jp-layout-horizontal';
    if (layout === 'auto' && this._isHorizontal) return 'jp-layout-horizontal';
    return '';
  }

  _applyLayout() {
    const el = this.container.querySelector('.jp-widget');
    if (el) el.classList.toggle('jp-layout-horizontal', this._getLayoutClass() === 'jp-layout-horizontal');
  }

  // Only meaningful once `this.data` is loaded (the effective layout depends
  // on embed_settings), so this runs after envelope apply, not from init().
  // Guarded so a refresh()/remount doesn't spin up a second observer.
  _setupLayoutObserver() {
    if (this._ro || this._destroyed) return;
    if (this._effectiveLayout() !== 'auto') return;
    if (typeof ResizeObserver === 'undefined') return;
    this._ro = new ResizeObserver(entries => {
      const width = entries[0]?.contentRect?.width;
      if (width === undefined) return;
      const wasHorizontal = this._isHorizontal;
      this._isHorizontal = width > 520;
      if (wasHorizontal !== this._isHorizontal) this._applyLayout();
    });
    this._ro.observe(this.container);
  }

  init(envelope) {
    renderLoading(this.container);
    if (envelope) {
      this._applyEnvelope(envelope);
    } else {
      this._load();
    }
  }

  _applyEnvelope(envelope) {
    // Guard: fetchTool returned a different tool type (admin switched mid-session
    // or SSE cache was stale on reconnect). Hand off rather than rendering poll
    // UI with poll_data: null, which crashes renderPoll.
    if (envelope.tool_type && envelope.tool_type !== 'poll') {
      this.opts.onToolSwitch?.({ tool_type: envelope.tool_type });
      return;
    }
    this.data = envelope;
    this.isStale = false;
    this.lastFetchedAt = null;
    this.feedback = null;
    this._saveCache();
    this._setupLayoutObserver();
    this._render();
    this._startSSE();
    if (this.opts.onLoad) this.opts.onLoad(this.data);
  }

  async _load() {
    try {
      this.data = await this.api.fetchTool(this.embedKey);
      if (this._destroyed) return;
      this._applyEnvelope(this.data);
    } catch (err) {
      if (this._destroyed) return;
      const cached = this._loadCache();
      if (cached?.data) {
        // Cached data may belong to a different tool type — hand off instead
        // of crashing renderPoll with poll_data: null.
        if (cached.data.tool_type && cached.data.tool_type !== 'poll') {
          this.opts.onToolSwitch?.({ tool_type: cached.data.tool_type });
          return;
        }
        this.data = cached.data;
        this.isStale = true;
        this.lastFetchedAt = cached.lastFetchedAt;
        this._setupLayoutObserver();
        this._render();
        this._startSSE();
        if (this.opts.onLoad) this.opts.onLoad(this.data);
      } else {
        renderError(this.container, 'Could not load poll. Please try again.');
        if (this.opts.onError) this.opts.onError(err);
      }
    }
  }

  async _vote(optionId) {
    if (this.submitting || this._destroyed) return;
    const pollData = this.data?.poll_data || {};
    const allowMultipleVotes = Boolean(pollData.allow_multiple_votes);
    const canChangeVote = pollData.can_change_vote !== false;
    const alreadyVoted = this.votedOptionIds.has(optionId);
    const hasVoted = this.votedOptionIds.size > 0;

    if (allowMultipleVotes) {
      if (!canChangeVote && hasVoted) return;
      if (this.pendingOptionIds.has(optionId)) {
        this.pendingOptionIds.delete(optionId);
      } else {
        this.pendingOptionIds.add(optionId);
      }
      this.feedback = null;
      this._render();
      return;
    }

    if (!canChangeVote && (alreadyVoted || (!allowMultipleVotes && hasVoted))) return;

    this.submitting = true;
    this.feedback = null;
    this._render();

    const removing = alreadyVoted;

    try {
      await this.api.vote(this.embedKey, optionId, removing);
      if (allowMultipleVotes) {
        if (removing) {
          this.votedOptionIds.delete(optionId);
        } else {
          this.votedOptionIds.add(optionId);
        }
      } else {
        this.votedOptionIds = removing ? new Set() : new Set([optionId]);
      }

      if (!this._sse?.connected) {
        this.data = await this.api.fetchTool(this.embedKey);
        this.isStale = false;
        this.lastFetchedAt = null;
        this._saveCache();
      }
      this.feedback = null;

      if (this.opts.onVote) this.opts.onVote({ optionId, removed: removing });
    } catch (err) {
      this.feedback = { type: 'error', message: err.message || 'Could not submit your vote. Please try again.' };
      if (this.opts.onError) this.opts.onError(err);
    } finally {
      this.submitting = false;
      if (!this._destroyed) this._render();
    }
  }

  async _submitMultipleVotes() {
    if (this.submitting || this._destroyed) return;
    const pollData = this.data?.poll_data || {};
    if (!pollData.allow_multiple_votes) return;
    if (pollData.can_change_vote === false && this.votedOptionIds.size > 0) return;

    const selectedIds = new Set(this.pendingOptionIds);
    const addedOptionIds = Array.from(selectedIds).filter(id => !this.votedOptionIds.has(id));
    const removedOptionIds = Array.from(this.votedOptionIds).filter(id => !selectedIds.has(id));
    if (addedOptionIds.length === 0 && removedOptionIds.length === 0) return;

    this.submitting = true;
    this.feedback = null;
    this._render();

    try {
      await Promise.all([
        ...addedOptionIds.map(id => this.api.vote(this.embedKey, id, false)),
        ...removedOptionIds.map(id => this.api.vote(this.embedKey, id, true)),
      ]);

      this.votedOptionIds = selectedIds;
      this.pendingOptionIds = new Set(selectedIds);
      if (!this._sse?.connected) {
        this.data = await this.api.fetchTool(this.embedKey);
        this.isStale = false;
        this.lastFetchedAt = null;
        this._saveCache();
      }
      this.feedback = null;

      if (this.opts.onVote) {
        this.opts.onVote({
          optionIds: Array.from(selectedIds),
          addedOptionIds,
          removedOptionIds,
        });
      }
    } catch (err) {
      this.feedback = { type: 'error', message: err.message || 'Could not submit your vote. Please try again.' };
      if (this.opts.onError) this.opts.onError(err);
    } finally {
      this.submitting = false;
      if (!this._destroyed) this._render();
    }
  }

  _render() {
    if (!this.data || this._destroyed) return;
    renderPoll(this.container, this.data, {
      votedOptionIds: Array.from(this.votedOptionIds),
      selectedOptionIds: Array.from(
        this.data.poll_data?.allow_multiple_votes ? this.pendingOptionIds : this.votedOptionIds
      ),
      submitting: this.submitting,
      feedback: this.feedback,
      onOptionClick: id => this._vote(id),
      onSubmit: () => this._submitMultipleVotes(),
      themeOverride: this.opts.theme,
      vars: { ...(this.data?.embed_settings?.vars || {}), ...(this.opts.vars || {}) },
      layoutClass: this._getLayoutClass(),
      isStale: this.isStale,
      lastFetchedAt: this.lastFetchedAt,
    });
  }

  refresh() {
    if (this._destroyed) return;
    renderLoading(this.container);
    this._load();
  }

  destroy() {
    this._destroyed = true;
    if (this._ro) { this._ro.disconnect(); this._ro = null; }
    if (this._sse) { this._sse.destroy(); this._sse = null; }
    this.container.innerHTML = '';
  }
}

/** @deprecated Use PollWidget — kept for backward compatibility */
export const Widget = PollWidget;
