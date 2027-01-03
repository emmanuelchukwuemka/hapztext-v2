(() => {
  const API = ''; // same-origin
  let token = localStorage.getItem('hapzo_admin_token') || '';
  let me = null;
  let currentScreen = 'dashboard';
  let contentFilter = 'all';
  let emojiCategoryFilter = 'chat';
  let stickerStatus = 'pending';
  let trendingPeriod = '24h';
  let callsTab = 'active';
  let socket = null;

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function toast(msg, type = '') {
    const el = $('#toast');
    el.textContent = msg;
    el.className = 'toast show' + (type ? ' ' + type : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { el.className = 'toast'; }, 3200);
  }

  function timeAgo(dateStr) {
    if (!dateStr) return '';
    const diff = (Date.now() - new Date(dateStr).getTime()) / 1000;
    if (diff < 60) return 'just now';
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
  }

  function fmtDuration(seconds) {
    const s = Math.max(0, seconds | 0);
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return m > 0 ? `${m}m ${rem}s` : `${rem}s`;
  }

  function fmtDate(dateStr) {
    if (!dateStr) return '—';
    return new Date(dateStr).toLocaleString();
  }

  // ─── API ──────────────────────────────────────────────────────────────
  async function api(path, opts = {}) {
    const res = await fetch(API + path, {
      ...opts,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(opts.headers || {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json?.errors?.detail || `Request failed (${res.status})`);
    return json.data;
  }

  // ─── DIALOG ───────────────────────────────────────────────────────────
  function openDialog(html, wide = false) {
    $('#dialogBox').innerHTML = html;
    $('#dialogBox').classList.toggle('wide', wide);
    $('#dialogOverlay').classList.add('open');
  }
  function closeDialog() {
    $('#dialogOverlay').classList.remove('open');
    $('#dialogBox').innerHTML = '';
  }
  $('#dialogOverlay').addEventListener('click', (e) => {
    if (e.target.id === 'dialogOverlay') closeDialog();
  });

  // ─── AUTH ─────────────────────────────────────────────────────────────
  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('#loginEmail').value.trim();
    const password = $('#loginPassword').value;
    const btn = $('#loginBtn');
    const errEl = $('#loginError');
    errEl.textContent = '';
    btn.disabled = true;
    btn.innerHTML = '<span class="btn-spinner"></span>';
    try {
      const res = await fetch(API + '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.errors?.detail || 'Login failed');
      token = json.data.tokens.auth;
      localStorage.setItem('hapzo_admin_token', token);
      await loadMeAndStart();
    } catch (err) {
      errEl.textContent = err.message;
    } finally {
      btn.disabled = false;
      btn.innerHTML = '<span>Sign In</span>';
    }
  });

  $('#logoutBtn').addEventListener('click', () => {
    localStorage.removeItem('hapzo_admin_token');
    token = '';
    me = null;
    if (socket) { socket.disconnect(); socket = null; }
    $('#app').classList.add('hidden');
    $('#loginScreen').classList.remove('hidden');
  });

  async function loadMeAndStart() {
    try {
      me = await api('/api/admin/me');
      if (!me || !me.id) throw new Error('Admin access required');
    } catch (err) {
      localStorage.removeItem('hapzo_admin_token');
      token = '';
      $('#loginError').textContent = 'This account does not have admin access.';
      return;
    }
    const canManageStaff = me.admin_role === 'master' || me.admin_permissions?.staffManage === true;
    $$('.master-only').forEach((el) => el.classList.toggle('hidden', !canManageStaff));

    $('#loginScreen').classList.add('hidden');
    $('#app').classList.remove('hidden');
    connectSocket();
    switchScreen('dashboard');
  }

  function connectSocket() {
    try {
      socket = io({ path: '/api/socket.io', transports: ['websocket', 'polling'] });
      socket.on('connect', () => socket.emit('authenticate', token));
      socket.on('call:age_alert', (payload) => {
        toast(`⚠ Age alert on a live call — ${payload?.reason || 'mismatch detected'}`, 'error');
        if (currentScreen === 'calls' && callsTab === 'active') renderCallsTab();
      });
    } catch (e) { /* socket.io script may be blocked offline — dashboard still works */ }
  }

  // ─── NAVIGATION ───────────────────────────────────────────────────────
  const titles = {
    dashboard: 'Dashboard', reports: 'Reports', users: 'Users', content: 'Content',
    emojis: 'Emojis', stickers: 'Stickers',
    trending: 'Trending', calls: 'Random Calls', appeals: 'Appeals', settings: 'Settings',
    staff: 'Staff Management', audit: 'Audit Log',
  };

  function switchScreen(screen) {
    currentScreen = screen;
    $$('.menu-item').forEach((el) => el.classList.toggle('active', el.dataset.screen === screen));
    $$('.screen').forEach((el) => el.classList.toggle('active', el.id === `screen-${screen}`));
    $('#topbarTitle').textContent = titles[screen] || '';
    loadScreen(screen);
  }

  $$('.menu-item').forEach((el) => el.addEventListener('click', () => switchScreen(el.dataset.screen)));
  $('#refreshBtn').addEventListener('click', () => loadScreen(currentScreen));

  function loadScreen(screen) {
    if (screen === 'dashboard') return loadDashboard();
    if (screen === 'reports') return loadReports();
    if (screen === 'users') return loadUsers();
    if (screen === 'content') return loadContent();
    if (screen === 'emojis') return loadEmojis();
    if (screen === 'stickers') return loadStickers();
    if (screen === 'trending') return loadTrending();
    if (screen === 'calls') return renderCallsTab();
    if (screen === 'appeals') return loadAppeals();
    if (screen === 'settings') return loadSettings();
    if (screen === 'staff') return loadStaff();
    if (screen === 'audit') return loadAuditLog();
  }

  // ─── DASHBOARD ────────────────────────────────────────────────────────
  async function loadDashboard() {
    const grid = $('#statsGrid');
    grid.innerHTML = '<div class="empty-note">Loading…</div>';
    try {
      const [stats, top] = await Promise.all([
        api('/api/admin/stats/overview'),
        api('/api/admin/dashboard/trending-top?limit=5'),
      ]);
      const cards = [
        { icon: 'fa-users', color: '#1976D2', value: stats.totalUsers, label: 'Total Users' },
        { icon: 'fa-user-plus', color: '#388E3C', value: stats.activeNow, label: 'Active Now' },
        { icon: 'fa-photo-film', color: '#7B1FA2', value: stats.totalPosts, label: 'Total Posts' },
        { icon: 'fa-phone', color: '#00838F', value: stats.activeCalls, label: 'Active Calls' },
        { icon: 'fa-flag', color: '#E53935', value: stats.pendingReports, label: 'Pending Reports' },
        { icon: 'fa-gavel', color: '#F57C00', value: stats.pendingAppeals, label: 'Pending Appeals' },
        { icon: 'fa-ban', color: '#5D4037', value: stats.bannedUsers, label: 'Banned Users' },
        { icon: 'fa-triangle-exclamation', color: '#C62828', value: stats.activeAgeAlerts, label: 'Age Alerts' },
      ];
      grid.innerHTML = cards.map((c) => `
        <div class="stat-card">
          <i class="fas ${c.icon}" style="color:${c.color}"></i>
          <div class="value">${c.value ?? 0}</div>
          <div class="label">${c.label}</div>
        </div>`).join('');

      const list = $('#dashTrendingList');
      list.innerHTML = top.length ? top.map((p, i) => `
        <div class="trending-item">
          <div class="rank">#${i + 1}</div>
          <div class="info">
            <div class="name">${escapeHtml(p.sender_username)}</div>
            <div class="stats">
              <span><i class="fas fa-heart"></i> ${p.like_count}</span>
              <span><i class="fas fa-comment"></i> ${p.comment_count}</span>
              <span><i class="fas fa-share"></i> ${p.share_count}</span>
              <span><i class="fas fa-fire"></i> ${p.score}</span>
            </div>
          </div>
        </div>`).join('') : '<div class="empty-note">No trending posts yet</div>';
    } catch (e) { toast(e.message, 'error'); }
  }

  // ─── REPORTS ──────────────────────────────────────────────────────────
  async function loadReports() {
    const el = $('#reportsList');
    el.innerHTML = '<div class="empty-note">Loading…</div>';
    try {
      const { result } = await api('/api/admin/reports?status=pending&pageSize=50');
      el.innerHTML = result.length ? result.map(reportCardHtml).join('') : '<div class="empty-note">No pending reports 🎉</div>';
      result.forEach((r) => wireReportCard(r));
    } catch (e) { toast(e.message, 'error'); }
  }

  function reportCardHtml(r) {
    return `
      <div class="report-card ${r.autoFlags?.length ? 'alert' : ''}" id="report-${r.id}">
        <div class="report-header">
          <div class="avatar"><i class="fas fa-user"></i></div>
          <div>
            <div class="title">${escapeHtml(r.username)} · <span style="text-transform:capitalize">${escapeHtml(r.contentType)}</span></div>
            <div class="sub">Reported by ${escapeHtml(r.reporterUsername)} · ${timeAgo(r.createdAt)} · ${r.totalReporters} total report${r.totalReporters === 1 ? '' : 's'}</div>
          </div>
        </div>
        <div class="violation-box">
          <div class="head"><i class="fas fa-triangle-exclamation"></i> Reason: ${escapeHtml(r.reason)}</div>
          <div class="body">${escapeHtml(r.details || 'No additional details provided.')}</div>
        </div>
        ${r.autoFlags?.length ? `
        <div class="autodetect-box">
          <i class="fas fa-robot"></i> Auto-detected: ${r.autoFlags.map(escapeHtml).join(', ')}
        </div>` : ''}
        <div class="media-preview" data-media-for="${r.id}" data-target-type="${r.targetType}" style="display:none">
          <div class="head"><i class="fas fa-photo-film"></i> Media Preview</div>
          <div class="body"></div>
        </div>
        <div class="action-row">
          <button class="btn btn-outline btn-ignore"><i class="fas fa-xmark"></i> Ignore</button>
          <button class="btn btn-orange btn-warn"><i class="fas fa-triangle-exclamation"></i> Warn User</button>
          ${r.targetType === 'post' ? `<button class="btn btn-red btn-delete-post" data-post-id="${r.targetId}"><i class="fas fa-trash"></i> Delete Post</button>` : ''}
        </div>
      </div>`;
  }

  function wireReportCard(r) {
    const card = $(`#report-${r.id}`);
    if (!card) return;
    if (r.targetType === 'post') {
      api(`/api/admin/reports/${r.id}/media`).then((m) => {
        if (!m?.mediaUrl) return;
        const box = card.querySelector(`[data-media-for="${r.id}"]`);
        box.style.display = 'block';
        const body = box.querySelector('.body');
        const url = m.mediaUrl;
        if (/\.(mp4|webm|mov)(\?|$)/i.test(url)) body.innerHTML = `<video src="${url}" controls></video>`;
        else if (/\.(mp3|wav|m4a|aac)(\?|$)/i.test(url)) body.innerHTML = `<audio src="${url}" controls></audio>`;
        else body.innerHTML = `<img src="${url}" alt="media" />`;
      }).catch(() => {});
    }
    card.querySelector('.btn-ignore').addEventListener('click', async () => {
      try { await api(`/api/admin/reports/${r.id}/ignore`, { method: 'POST' }); toast('Report ignored', 'success'); loadReports(); loadDashboard(); }
      catch (e) { toast(e.message, 'error'); }
    });
    card.querySelector('.btn-warn').addEventListener('click', async () => {
      try { const res = await api(`/api/admin/reports/${r.id}/warn`, { method: 'POST' }); toast(`Warned ${res.warned}`, 'success'); loadReports(); }
      catch (e) { toast(e.message, 'error'); }
    });
    const delBtn = card.querySelector('.btn-delete-post');
    if (delBtn) delBtn.addEventListener('click', () => {
      openDialog(`
        <div class="title">Delete this post?</div>
        <div class="body">This permanently removes the post. This cannot be undone.</div>
        <div class="actions">
          <button class="btn btn-outline" id="cancelDel">Cancel</button>
          <button class="btn btn-red" id="confirmDel">Delete Post</button>
        </div>`);
      $('#cancelDel').addEventListener('click', closeDialog);
      $('#confirmDel').addEventListener('click', async () => {
        try { await api(`/api/admin/posts/${delBtn.dataset.postId}`, { method: 'DELETE' }); toast('Post deleted', 'success'); closeDialog(); loadReports(); }
        catch (e) { toast(e.message, 'error'); }
      });
    });
  }

  // ─── USERS ────────────────────────────────────────────────────────────
  let userSearchTimer = null;
  $('#userSearch').addEventListener('input', () => {
    clearTimeout(userSearchTimer);
    userSearchTimer = setTimeout(loadUsers, 350);
  });

  async function loadUsers() {
    const el = $('#usersList');
    el.innerHTML = '<div class="empty-note">Loading…</div>';
    try {
      const search = $('#userSearch').value.trim();
      const { result } = await api(`/api/admin/users?search=${encodeURIComponent(search)}&pageSize=50`);
      el.innerHTML = result.length ? result.map(userCardHtml).join('') : '<div class="empty-note">No users found</div>';
      result.forEach((u) => {
        $(`#user-${u.id}`)?.addEventListener('click', () => openUserDetail(u.id));
      });
    } catch (e) { toast(e.message, 'error'); }
  }

  function initials(name) {
    return (name || '?').slice(0, 2).toUpperCase();
  }

  function userCardHtml(u) {
    const chips = [];
    if (u.is_banned) chips.push(`<span class="chip red">Banned</span>`);
    if (u.ban_expires_at && new Date(u.ban_expires_at) > new Date()) chips.push(`<span class="chip orange">Suspended</span>`);
    if (u.warnings_count > 0) chips.push(`<span class="chip orange">${u.warnings_count} warning${u.warnings_count === 1 ? '' : 's'}</span>`);
    if (u.calls_restricted) chips.push(`<span class="chip purple">Calls Restricted</span>`);
    if (!chips.length) chips.push(`<span class="chip green">Good Standing</span>`);
    return `
      <div class="user-card ${u.is_banned ? 'suspended' : ''}" id="user-${u.id}">
        <div class="avatar">${initials(u.username)}</div>
        <div class="info">
          <div class="name">${escapeHtml(u.username)}</div>
          <div class="email">${escapeHtml(u.email)}</div>
          <div class="chips">${chips.join('')}</div>
        </div>
        <button class="menu-btn"><i class="fas fa-chevron-right"></i></button>
      </div>`;
  }

  async function openUserDetail(id) {
    let u;
    try { u = await api(`/api/admin/users/${id}`); } catch (e) { return toast(e.message, 'error'); }
    const banInfo = u.is_banned
      ? (u.ban_expires_at ? `Suspended until ${fmtDate(u.ban_expires_at)}` : 'Permanently banned')
      : 'Not banned';
    openDialog(`
      <div class="title">${escapeHtml(u.username)}</div>
      <div class="body">
        <p><strong>Email:</strong> ${escapeHtml(u.email)}</p>
        <p><strong>Joined:</strong> ${fmtDate(u.created_at)}</p>
        <p><strong>Posts:</strong> ${u.postCount} &nbsp; <strong>Warnings:</strong> ${u.warnings_count}</p>
        <p><strong>Status:</strong> ${banInfo}</p>
        <p><strong>Reports against:</strong> ${u.reportsAgainst}</p>
        ${u.violations?.length ? `
          <p style="margin-top:10px"><strong>Recent violations:</strong></p>
          <ul style="margin:6px 0 0 18px">
            ${u.violations.map((v) => `<li>${escapeHtml(v.reason)} — ${v.status} (${timeAgo(v.created_at)})</li>`).join('')}
          </ul>` : ''}
      </div>
      <div class="actions" style="flex-wrap:wrap">
        <button class="btn btn-orange" id="udWarn"><i class="fas fa-triangle-exclamation"></i> Warn</button>
        <button class="btn btn-orange" id="udSuspend"><i class="fas fa-clock"></i> Suspend</button>
        ${u.is_banned
          ? `<button class="btn btn-green" id="udLift"><i class="fas fa-unlock"></i> Lift Ban</button>`
          : `<button class="btn btn-red" id="udBan"><i class="fas fa-ban"></i> Ban</button>`}
        <button class="btn btn-outline" id="udClose">Close</button>
      </div>`);
    $('#udClose').addEventListener('click', closeDialog);
    $('#udWarn').addEventListener('click', async () => {
      try { await api(`/api/admin/users/${id}/warn`, { method: 'POST' }); toast('User warned', 'success'); closeDialog(); loadUsers(); }
      catch (e) { toast(e.message, 'error'); }
    });
    $('#udSuspend').addEventListener('click', () => openSuspendDialog(id));
    if (u.is_banned) {
      $('#udLift').addEventListener('click', async () => {
        try { await api(`/api/admin/users/${id}/lift-ban`, { method: 'POST' }); toast('Ban lifted', 'success'); closeDialog(); loadUsers(); }
        catch (e) { toast(e.message, 'error'); }
      });
    } else {
      $('#udBan').addEventListener('click', async () => {
        try { await api(`/api/admin/users/${id}/ban`, { method: 'POST', body: { reason: 'Policy violation' } }); toast('User banned', 'success'); closeDialog(); loadUsers(); }
        catch (e) { toast(e.message, 'error'); }
      });
    }
  }

  function openSuspendDialog(id) {
    openDialog(`
      <div class="title">Suspend user</div>
      <div class="body">
        <label class="field-label">Duration</label>
        <select id="suspendDays" style="width:100%;padding:10px;border:1px solid #ddd;border-radius:8px;margin-bottom:12px">
          <option value="1">1 day</option>
          <option value="7" selected>7 days</option>
          <option value="30">30 days</option>
        </select>
        <label class="field-label">Reason</label>
        <textarea id="suspendReason" rows="3" placeholder="Reason for suspension"></textarea>
      </div>
      <div class="actions">
        <button class="btn btn-outline" id="susCancel">Cancel</button>
        <button class="btn btn-orange" id="susConfirm">Suspend</button>
      </div>`);
    $('#susCancel').addEventListener('click', closeDialog);
    $('#susConfirm').addEventListener('click', async () => {
      try {
        await api(`/api/admin/users/${id}/suspend`, {
          method: 'POST',
          body: { days: parseInt($('#suspendDays').value, 10), reason: $('#suspendReason').value || null },
        });
        toast('User suspended', 'success'); closeDialog(); loadUsers();
      } catch (e) { toast(e.message, 'error'); }
    });
  }

  // ─── CONTENT ──────────────────────────────────────────────────────────
  $$('#contentFilters .filter-chip').forEach((chip) => chip.addEventListener('click', () => {
    contentFilter = chip.dataset.type;
    $$('#contentFilters .filter-chip').forEach((c) => c.classList.toggle('active', c === chip));
    loadContent();
  }));

  async function loadContent() {
    const grid = $('#contentGrid');
    grid.innerHTML = '<div class="empty-note">Loading…</div>';
    try {
      const type = contentFilter === 'all' ? '' : `&type=${contentFilter}`;
      const { result } = await api(`/api/admin/content?pageSize=48${type}`);
      grid.innerHTML = result.length ? result.map(contentCardHtml).join('') : '<div class="empty-note">No content found</div>';
      result.forEach((p) => {
        $(`#content-view-${p.id}`)?.addEventListener('click', () => openContentViewer(p));
        $(`#content-del-${p.id}`)?.addEventListener('click', () => deleteContent(p.id));
      });
    } catch (e) { toast(e.message, 'error'); }
  }

  function contentCardHtml(p) {
    let preview;
    const images = p.image_files?.length ? p.image_files : (p.image_content ? [p.image_content] : []);
    if (p.post_format === 'image' && images.length) {
      preview = `<img src="${images[0]}" />${images.length > 1 ? `<div class="preview-badge"><i class="fas fa-images"></i> ${images.length}</div>` : ''}`;
    } else if (p.post_format === 'video' && p.video_content) preview = `<video src="${p.video_content}" muted></video>`;
    else if (p.post_format === 'audio' && p.audio_content) preview = `<div class="type"><i class="fas fa-music" style="font-size:28px"></i><br/>Audio</div>`;
    else preview = `<div class="type text-preview">${escapeHtml((p.text_content || '').slice(0, 140)) || '<i class="fas fa-align-left" style="font-size:28px"></i>'}</div>`;
    return `
      <div class="content-card">
        <div class="preview" id="content-view-${p.id}">${preview}</div>
        <div class="body">
          <div class="by">${escapeHtml(p.sender_username)} · ${timeAgo(p.created_at)}</div>
          <div class="stats">
            <span><i class="fas fa-heart"></i> ${p.like_count}</span>
            <span><i class="fas fa-share"></i> ${p.share_count}</span>
          </div>
          <button class="btn btn-red" id="content-del-${p.id}"><i class="fas fa-trash"></i> Delete</button>
        </div>
      </div>`;
  }

  function openContentViewer(p) {
    let body;
    const images = p.image_files?.length ? p.image_files : (p.image_content ? [p.image_content] : []);
    if (p.post_format === 'image' && images.length) {
      body = images.map((url) => `<img src="${url}" class="media-full" style="margin-bottom:10px" />`).join('');
    } else if (p.post_format === 'video' && p.video_content) {
      body = `<video src="${p.video_content}" class="media-full" controls autoplay></video>`;
    } else if (p.post_format === 'audio' && p.audio_content) {
      body = `<audio src="${p.audio_content}" class="media-full-audio" controls autoplay></audio>`;
    } else {
      body = `<div class="text-full">${escapeHtml(p.text_content || 'No text content')}</div>`;
    }
    openDialog(`
      <div class="title">${escapeHtml(p.sender_username)} · ${timeAgo(p.created_at)}</div>
      <div class="body">${body}</div>
      <div class="actions">
        <button class="btn btn-outline" id="cvClose">Close</button>
      </div>`, true);
    $('#cvClose').addEventListener('click', closeDialog);
  }

  async function deleteContent(id) {
    openDialog(`
      <div class="title">Delete this post?</div>
      <div class="body">This permanently removes the post.</div>
      <div class="actions">
        <button class="btn btn-outline" id="cCancel">Cancel</button>
        <button class="btn btn-red" id="cConfirm">Delete</button>
      </div>`);
    $('#cCancel').addEventListener('click', closeDialog);
    $('#cConfirm').addEventListener('click', async () => {
      try { await api(`/api/admin/posts/${id}`, { method: 'DELETE' }); toast('Post deleted', 'success'); closeDialog(); loadContent(); }
      catch (e) { toast(e.message, 'error'); }
    });
  }

  // ─── EMOJIS ───────────────────────────────────────────────────────────
  $('#emojiAddBtn').addEventListener('click', () => openAddEmojiDialog());

  async function uploadAdminFile(file) {
    const form = new FormData();
    form.append('file', file);
    const res = await fetch(API + '/api/media/upload', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json?.errors?.detail || `Upload failed (${res.status})`);
    return json.data.url;
  }

  function openAddEmojiDialog() {
    openDialog(`
      <div class="title">Add Emoji</div>
      <div class="body">
        <label class="field-label">Image</label>
        <input type="file" id="emojiFile" accept="image/*" />
        <label class="field-label">Name (used as [e:name] in chat)</label>
        <input type="text" id="emojiName" placeholder="e.g. party_face" />
        <div class="error-text" id="emojiAddError"></div>
      </div>
      <div class="actions">
        <button class="btn btn-outline" id="emojiAddCancel">Cancel</button>
        <button class="btn btn-primary" id="emojiAddSave">Add</button>
      </div>`);
    $('#emojiAddCancel').addEventListener('click', closeDialog);
    $('#emojiAddSave').addEventListener('click', async () => {
      const file = $('#emojiFile').files[0];
      const name = $('#emojiName').value.trim();
      const errEl = $('#emojiAddError');
      if (!file || !name) { errEl.textContent = 'An image and a name are required'; return; }
      const btn = $('#emojiAddSave');
      btn.disabled = true;
      try {
        const imageUrl = await uploadAdminFile(file);
        await api('/api/admin/emojis', { method: 'POST', body: { name, imageUrl } });
        toast('Emoji added', 'success');
        closeDialog();
        loadEmojis();
      } catch (e) {
        errEl.textContent = e.message;
        btn.disabled = false;
      }
    });
  }

  const EMOJI_CATEGORY_LABELS = { chat: 'Chat', comment: 'Comment', reaction: 'Reaction' };
  let allEmojis = [];

  $$('#emojiCategoryFilters .filter-chip').forEach((chip) => chip.addEventListener('click', () => {
    emojiCategoryFilter = chip.dataset.cat;
    $$('#emojiCategoryFilters .filter-chip').forEach((c) => c.classList.toggle('active', c === chip));
    renderEmojiGrid();
  }));

  async function loadEmojis() {
    const grid = $('#emojiGrid');
    grid.innerHTML = '<div class="empty-note">Loading…</div>';
    try {
      const { result } = await api('/api/admin/emojis');
      allEmojis = result;
      renderEmojiGrid();
    } catch (e) { toast(e.message, 'error'); }
  }

  function renderEmojiGrid() {
    const grid = $('#emojiGrid');
    const reactionCount = allEmojis.filter((em) => em.category === 'reaction').length;
    const counter = $('#emojiReactionCount');
    if (counter) counter.textContent = `${reactionCount}/6 reaction slots used`;
    const shown = allEmojis.filter((em) => (em.category || 'chat') === emojiCategoryFilter);
    grid.innerHTML = shown.length ? shown.map(emojiCardHtml).join('') : '<div class="empty-note">Nothing in this category yet</div>';
    shown.forEach((em) => {
      $(`#emoji-rename-${em.id}`)?.addEventListener('click', () => renameEmoji(em));
      $(`#emoji-blur-${em.id}`)?.addEventListener('click', () => toggleBlurEmoji(em));
      $(`#emoji-del-${em.id}`)?.addEventListener('click', () => deleteEmoji(em.id));
      for (const cat of Object.keys(EMOJI_CATEGORY_LABELS)) {
        $(`#emoji-cat-${cat}-${em.id}`)?.addEventListener('click', () => setEmojiCategory(em, cat));
      }
    });
  }

  function emojiCardHtml(em) {
    const cat = em.category || 'chat';
    return `
      <div class="content-card">
        <div class="preview" style="${em.is_blurred ? 'filter:blur(10px)' : ''}">
          <img src="${em.image_url}" />
          ${cat !== 'chat' ? `<div class="preview-badge"><i class="fas fa-face-smile"></i> ${EMOJI_CATEGORY_LABELS[cat]}</div>` : ''}
        </div>
        <div class="body">
          <div class="by">[e:${escapeHtml(em.name)}]</div>
          <div style="display:flex; gap:6px; margin-bottom:8px">
            <button class="btn btn-outline" style="flex:1" id="emoji-rename-${em.id}"><i class="fas fa-pen"></i></button>
            <button class="btn btn-outline" style="flex:1" id="emoji-blur-${em.id}"><i class="fas fa-eye${em.is_blurred ? '' : '-slash'}"></i></button>
          </div>
          <div style="display:flex; gap:4px; margin-bottom:8px">
            ${Object.entries(EMOJI_CATEGORY_LABELS).map(([k, label]) => `
              <button class="btn ${cat === k ? 'btn-orange' : 'btn-outline'}" style="flex:1; padding:6px 4px; font-size:11px" id="emoji-cat-${k}-${em.id}">${label}</button>
            `).join('')}
          </div>
          <button class="btn btn-red" id="emoji-del-${em.id}"><i class="fas fa-trash"></i> Delete</button>
        </div>
      </div>`;
  }

  async function setEmojiCategory(em, category) {
    if (em.category === category) return;
    try {
      await api(`/api/admin/emojis/${em.id}/category`, { method: 'PUT', body: { category } });
      toast(`Moved to ${EMOJI_CATEGORY_LABELS[category]}`, 'success');
      loadEmojis();
    } catch (e) { toast(e.message, 'error'); }
  }

  function renameEmoji(em) {
    openDialog(`
      <div class="title">Rename Emoji</div>
      <div class="body">
        <label class="field-label">Name</label>
        <input type="text" id="emojiRenameInput" value="${escapeHtml(em.name)}" />
        <div class="error-text" id="emojiRenameError"></div>
      </div>
      <div class="actions">
        <button class="btn btn-outline" id="emojiRenameCancel">Cancel</button>
        <button class="btn btn-primary" id="emojiRenameSave">Save</button>
      </div>`);
    $('#emojiRenameCancel').addEventListener('click', closeDialog);
    $('#emojiRenameSave').addEventListener('click', async () => {
      const name = $('#emojiRenameInput').value.trim();
      if (!name) return;
      try {
        await api(`/api/admin/emojis/${em.id}`, { method: 'PATCH', body: { name } });
        toast('Emoji renamed', 'success');
        closeDialog();
        loadEmojis();
      } catch (e) { $('#emojiRenameError').textContent = e.message; }
    });
  }

  async function toggleBlurEmoji(em) {
    try {
      await api(`/api/admin/emojis/${em.id}/blur`, { method: 'PUT', body: { isBlurred: !em.is_blurred } });
      toast(em.is_blurred ? 'Emoji unblurred' : 'Emoji blurred', 'success');
      loadEmojis();
    } catch (e) { toast(e.message, 'error'); }
  }

  async function deleteEmoji(id) {
    openDialog(`
      <div class="title">Delete this emoji?</div>
      <div class="body">It will no longer render anywhere it's used in chat.</div>
      <div class="actions">
        <button class="btn btn-outline" id="eCancel">Cancel</button>
        <button class="btn btn-red" id="eConfirm">Delete</button>
      </div>`);
    $('#eCancel').addEventListener('click', closeDialog);
    $('#eConfirm').addEventListener('click', async () => {
      try { await api(`/api/admin/emojis/${id}`, { method: 'DELETE' }); toast('Emoji deleted', 'success'); closeDialog(); loadEmojis(); }
      catch (e) { toast(e.message, 'error'); }
    });
  }

  // ─── STICKERS (moderation) ──────────────────────────────────────────────
  $$('#stickerFilters .filter-chip').forEach((chip) => chip.addEventListener('click', () => {
    stickerStatus = chip.dataset.status;
    $$('#stickerFilters .filter-chip').forEach((c) => c.classList.toggle('active', c === chip));
    loadStickers();
  }));

  async function loadStickers() {
    const grid = $('#stickerGrid');
    grid.innerHTML = '<div class="empty-note">Loading…</div>';
    try {
      const { result } = await api(`/api/admin/stickers?status=${stickerStatus}`);
      grid.innerHTML = result.length ? result.map(stickerCardHtml).join('') : '<div class="empty-note">Nothing here</div>';
      result.forEach((s) => {
        $(`#sticker-approve-${s.id}`)?.addEventListener('click', async () => {
          try { await api(`/api/admin/stickers/${s.id}/approve`, { method: 'PUT' }); toast('Sticker approved', 'success'); loadStickers(); }
          catch (e) { toast(e.message, 'error'); }
        });
        $(`#sticker-blur-${s.id}`)?.addEventListener('click', async () => {
          try { await api(`/api/admin/stickers/${s.id}/blur`, { method: 'PUT', body: { isBlurred: !s.is_blurred } }); toast(s.is_blurred ? 'Sticker unblurred' : 'Sticker blurred', 'success'); loadStickers(); }
          catch (e) { toast(e.message, 'error'); }
        });
        $(`#sticker-clear-${s.id}`)?.addEventListener('click', async () => {
          try { await api(`/api/admin/stickers/${s.id}/clear-reports`, { method: 'POST' }); toast('Reports cleared', 'success'); loadStickers(); }
          catch (e) { toast(e.message, 'error'); }
        });
        $(`#sticker-del-${s.id}`)?.addEventListener('click', () => deleteSticker(s.id));
      });
    } catch (e) { toast(e.message, 'error'); }
  }

  function stickerCardHtml(s) {
    return `
      <div class="content-card">
        <div class="preview" style="${s.is_blurred ? 'filter:blur(10px)' : ''}">
          <img src="${s.image_url}" />
          ${s.report_count > 0 ? `<div class="preview-badge"><i class="fas fa-flag"></i> ${s.report_count}</div>` : ''}
        </div>
        <div class="body">
          <div class="by">${escapeHtml(s.owner_username)} · ${timeAgo(s.created_at)}</div>
          <div style="display:flex; gap:6px; margin-bottom:8px">
            ${!s.approved ? `<button class="btn btn-green" style="flex:1" id="sticker-approve-${s.id}"><i class="fas fa-check"></i> Approve</button>` : ''}
            <button class="btn btn-outline" style="flex:1" id="sticker-blur-${s.id}"><i class="fas fa-eye${s.is_blurred ? '' : '-slash'}"></i></button>
          </div>
          ${s.report_count > 0 ? `<button class="btn btn-outline" style="width:100%; margin-bottom:8px" id="sticker-clear-${s.id}"><i class="fas fa-flag-checkered"></i> Clear Reports</button>` : ''}
          <button class="btn btn-red" id="sticker-del-${s.id}"><i class="fas fa-trash"></i> Delete</button>
        </div>
      </div>`;
  }

  async function deleteSticker(id) {
    openDialog(`
      <div class="title">Delete this sticker?</div>
      <div class="body">This permanently removes it, including from anyone who already has it shared with them.</div>
      <div class="actions">
        <button class="btn btn-outline" id="sCancel">Cancel</button>
        <button class="btn btn-red" id="sConfirm">Delete</button>
      </div>`);
    $('#sCancel').addEventListener('click', closeDialog);
    $('#sConfirm').addEventListener('click', async () => {
      try { await api(`/api/admin/stickers/${id}`, { method: 'DELETE' }); toast('Sticker deleted', 'success'); closeDialog(); loadStickers(); }
      catch (e) { toast(e.message, 'error'); }
    });
  }

  // ─── TRENDING ─────────────────────────────────────────────────────────
  $$('#screen-trending .filter-chip').forEach((chip) => chip.addEventListener('click', () => {
    trendingPeriod = chip.dataset.period;
    $$('#screen-trending .filter-chip').forEach((c) => c.classList.toggle('active', c === chip));
    loadTrending();
  }));

  async function loadTrending() {
    const el = $('#trendingList');
    el.innerHTML = '<div class="empty-note">Loading…</div>';
    try {
      const rows = await api(`/api/admin/trending?period=${trendingPeriod}&limit=30`);
      el.innerHTML = rows.length ? rows.map(trendItemHtml).join('') : '<div class="empty-note">No trending posts in this period</div>';
      rows.forEach((p) => {
        $(`#trend-remove-${p.id}`)?.addEventListener('click', async () => {
          try { await api(`/api/admin/trending/${p.id}/remove`, { method: 'POST' }); toast('Removed from trending', 'success'); loadTrending(); }
          catch (e) { toast(e.message, 'error'); }
        });
        $(`#trend-boost-${p.id}`)?.addEventListener('click', async () => {
          try { await api(`/api/admin/posts/${p.id}/boost`, { method: 'POST' }); toast('Post boosted', 'success'); loadTrending(); }
          catch (e) { toast(e.message, 'error'); }
        });
      });
    } catch (e) { toast(e.message, 'error'); }
  }

  function trendItemHtml(p, i) {
    return `
      <div class="trend-item">
        <div class="head">
          <div class="rank-badge">#${i + 1}</div>
          <div>
            <div style="font-weight:700">${escapeHtml(p.sender_username)}</div>
            <div style="font-size:12px;color:var(--text-lo)">${escapeHtml(p.post_format)} · ${timeAgo(p.created_at)}</div>
          </div>
        </div>
        <div class="metrics">
          <span class="metric-chip chip blue"><i class="fas fa-heart"></i> ${p.like_count} likes</span>
          <span class="metric-chip chip purple"><i class="fas fa-comment"></i> ${p.comment_count} comments</span>
          <span class="metric-chip chip green"><i class="fas fa-share"></i> ${p.share_count} shares</span>
          <span class="metric-chip chip orange"><i class="fas fa-fire"></i> score ${p.score}</span>
        </div>
        <div class="action-row">
          <button class="btn btn-outline" id="trend-remove-${p.id}"><i class="fas fa-eye-slash"></i> Remove</button>
          <button class="btn btn-orange" id="trend-boost-${p.id}"><i class="fas fa-rocket"></i> Boost</button>
        </div>
      </div>`;
  }

  // ─── RANDOM CALLS ─────────────────────────────────────────────────────
  $$('#screen-calls .tab').forEach((tab) => tab.addEventListener('click', () => {
    callsTab = tab.dataset.tab;
    $$('#screen-calls .tab').forEach((t) => t.classList.toggle('active', t === tab));
    renderCallsTab();
  }));

  async function renderCallsTab() {
    const el = $('#callsTabContent');
    el.innerHTML = '<div class="empty-note">Loading…</div>';
    try {
      if (callsTab === 'active') {
        const calls = await api('/api/admin/calls/active');
        el.innerHTML = calls.length ? calls.map(activeCallHtml).join('') : '<div class="empty-note">No active calls right now</div>';
        calls.forEach((c) => {
          $(`#call-end-${c.dbId || c.id}`)?.addEventListener('click', () => endCall(c.dbId || c.id));
        });
      } else if (callsTab === 'history') {
        const calls = await api('/api/admin/calls/history?limit=50');
        el.innerHTML = calls.length ? calls.map(historyCallHtml).join('') : '<div class="empty-note">No call history yet</div>';
      } else {
        const rows = await api('/api/admin/users/flagged');
        el.innerHTML = rows.length ? rows.map(flaggedUserHtml).join('') : '<div class="empty-note">No flagged users</div>';
        rows.forEach((r) => {
          $(`#watch-${r.userId}`)?.addEventListener('click', async () => {
            try { await api(`/api/admin/users/${r.userId}/watch-calls`, { method: 'POST' }); toast('User flagged for call monitoring', 'success'); renderCallsTab(); }
            catch (e) { toast(e.message, 'error'); }
          });
          $(`#restrict-${r.userId}`)?.addEventListener('click', async () => {
            try { await api(`/api/admin/users/${r.userId}/restrict-random-calls`, { method: 'POST' }); toast('Random calls restricted', 'success'); renderCallsTab(); }
            catch (e) { toast(e.message, 'error'); }
          });
        });
      }
    } catch (e) { toast(e.message, 'error'); }
  }

  function activeCallHtml(c) {
    const id = c.dbId || c.id;
    const icon = c.ageAlert ? 'alert' : (c.callType === 'video' ? 'video' : 'voice');
    const iconGlyph = c.ageAlert ? 'fa-triangle-exclamation' : (c.callType === 'video' ? 'fa-video' : 'fa-phone');
    return `
      <div class="call-card ${c.ageAlert ? 'age-alert' : ''}">
        ${c.ageAlert ? `
        <div class="age-banner">
          <i class="fas fa-triangle-exclamation"></i>
          <div>
            <div class="title">⚠ CRITICAL AGE ALERT</div>
            <div class="msg">${escapeHtml(c.ageAlertReason || 'Age mismatch detected between participants')}</div>
          </div>
        </div>` : ''}
        <div class="call-row">
          <div class="type-icon ${icon}"><i class="fas ${iconGlyph}"></i></div>
          <div class="details">
            <div class="pair">${escapeHtml(c.callerUsername)} ↔ ${escapeHtml(c.calleeUsername)}</div>
            <div class="meta">${escapeHtml(c.callType || 'voice')} · ${fmtDuration(c.durationSeconds)} elapsed${c.isDiscover ? ' · Random Match' : ''}</div>
          </div>
          <span class="live-badge ${c.ageAlert ? 'danger' : ''}"><span class="live-dot"></span> LIVE</span>
        </div>
        <div class="action-row">
          <button class="btn ${c.ageAlert ? 'btn-red' : 'btn-outline'}" id="call-end-${id}">
            <i class="fas fa-phone-slash"></i> ${c.ageAlert ? 'END IMMEDIATELY' : 'End Call'}
          </button>
        </div>
      </div>`;
  }

  function historyCallHtml(c) {
    return `
      <div class="call-card">
        <div class="call-row">
          <div class="type-icon ${c.call_type === 'video' ? 'video' : 'voice'}"><i class="fas ${c.call_type === 'video' ? 'fa-video' : 'fa-phone'}"></i></div>
          <div class="details">
            <div class="pair">${escapeHtml(c.caller_username)} ↔ ${escapeHtml(c.callee_username || 'N/A')}</div>
            <div class="meta">${c.status} · ${fmtDate(c.started_at)}${c.reports_count > 0 ? ` · ${c.reports_count} report(s)` : ''}${c.age_alert ? ' · ⚠ age alert' : ''}</div>
          </div>
        </div>
      </div>`;
  }

  function flaggedUserHtml(r) {
    return `
      <div class="user-card">
        <div class="avatar">${initials(r.username)}</div>
        <div class="info">
          <div class="name">${escapeHtml(r.username)}</div>
          <div class="email">${r.totalCalls} calls · ${r.reportsReceived} reports · rate ${r.reportRate}</div>
          <div class="chips">
            <span class="chip ${r.status === 'High Risk' ? 'red' : 'orange'}">${r.status}</span>
            ${r.watched ? '<span class="chip blue">Watched</span>' : ''}
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:6px">
          <button class="btn btn-outline" id="watch-${r.userId}" style="font-size:11px">Watch</button>
          <button class="btn btn-red" id="restrict-${r.userId}" style="font-size:11px">Restrict</button>
        </div>
      </div>`;
  }

  async function endCall(id) {
    try { await api(`/api/admin/calls/${id}/end`, { method: 'POST', body: { reason: 'admin_action' } }); toast('Call ended', 'success'); renderCallsTab(); }
    catch (e) { toast(e.message, 'error'); }
  }

  // ─── APPEALS ──────────────────────────────────────────────────────────
  async function loadAppeals() {
    const el = $('#appealsList');
    el.innerHTML = '<div class="empty-note">Loading…</div>';
    try {
      const rows = await api('/api/admin/appeals');
      el.innerHTML = rows.length ? rows.map(appealCardHtml).join('') : '<div class="empty-note">No appeals to review</div>';
      rows.forEach((a) => {
        if (a.status !== 'pending') return;
        $(`#appeal-approve-${a.id}`)?.addEventListener('click', async () => {
          try { await api(`/api/admin/appeals/${a.id}/approve`, { method: 'POST' }); toast('Appeal approved, ban lifted', 'success'); loadAppeals(); }
          catch (e) { toast(e.message, 'error'); }
        });
        $(`#appeal-deny-${a.id}`)?.addEventListener('click', async () => {
          try { await api(`/api/admin/appeals/${a.id}/deny`, { method: 'POST' }); toast('Appeal denied', 'success'); loadAppeals(); }
          catch (e) { toast(e.message, 'error'); }
        });
      });
    } catch (e) { toast(e.message, 'error'); }
  }

  function appealCardHtml(a) {
    return `
      <div class="appeal-card">
        <div class="appeal-header">
          <i class="fas fa-gavel gavel"></i>
          <div class="info">
            <div class="title">${escapeHtml(a.username)}</div>
            <div class="sub">Submitted ${timeAgo(a.created_at)} · <span class="chip ${a.status === 'pending' ? 'orange' : a.status === 'approved' ? 'green' : 'red'}">${a.status}</span></div>
          </div>
        </div>
        <div class="violation-summary">
          <div class="head">Original violation</div>
          ${escapeHtml(a.violation_type || 'Not specified')}${a.original_action ? ` — action taken: ${escapeHtml(a.original_action)}` : ''}
        </div>
        <div class="appeal-message">
          <div class="head">User's appeal message</div>
          ${escapeHtml(a.message || 'No message provided')}
        </div>
        ${a.status === 'pending' ? `
        <div class="action-row">
          <button class="btn btn-outline" id="appeal-deny-${a.id}"><i class="fas fa-xmark"></i> Deny</button>
          <button class="btn btn-green" id="appeal-approve-${a.id}"><i class="fas fa-check"></i> Approve &amp; Lift Ban</button>
        </div>` : ''}
      </div>`;
  }

  // ─── SETTINGS ─────────────────────────────────────────────────────────
  async function loadSettings() {
    try {
      const [settings, words, rules] = await Promise.all([
        api('/api/admin/settings'),
        api('/api/admin/banned-words'),
        api('/api/admin/rules'),
      ]);
      $('#guidelinesText').value = settings.communityGuidelines || '';
      renderBannedWords(words);
      renderRules(rules);
    } catch (e) { toast(e.message, 'error'); }
  }

  function renderBannedWords(words) {
    const el = $('#bannedWordsTags');
    el.innerHTML = words.length ? words.map((w) => `
      <span class="tag" data-word="${escapeHtml(w)}">${escapeHtml(w)} <i class="fas fa-xmark"></i></span>`).join('') : '<span style="color:var(--text-lo);font-size:12px">No banned words yet</span>';
    $$('#bannedWordsTags .tag i').forEach((icon) => icon.addEventListener('click', async () => {
      const word = icon.parentElement.dataset.word;
      try { await api(`/api/admin/banned-words/${encodeURIComponent(word)}`, { method: 'DELETE' }); loadSettings(); }
      catch (e) { toast(e.message, 'error'); }
    }));
  }

  $('#addBannedWordBtn').addEventListener('click', async () => {
    const input = $('#bannedWordInput');
    const word = input.value.trim();
    if (!word) return;
    try { await api('/api/admin/banned-words', { method: 'POST', body: { word } }); input.value = ''; loadSettings(); toast('Banned word added', 'success'); }
    catch (e) { toast(e.message, 'error'); }
  });

  const ruleColors = { flag: '#FF9800', warn: '#F57C00', remove: '#E53935', ban: '#B71C1C' };
  function renderRules(rules) {
    const el = $('#rulesList');
    el.innerHTML = rules.length ? rules.map((r) => `
      <div class="rule-card">
        <div class="icon" style="background:${ruleColors[r.action] || '#999'}"><i class="fas fa-list-check"></i></div>
        <div class="body">
          <div class="name">${escapeHtml(r.name)}</div>
          <div class="pattern">${escapeHtml(r.pattern)}</div>
          <div class="meta">
            <span class="chip orange">${escapeHtml(r.action)}</span>
            <span>${r.strikes} strike${r.strikes === 1 ? '' : 's'}</span>
          </div>
        </div>
        <button class="btn btn-outline" id="rule-del-${r.id}" style="font-size:11px">Delete</button>
      </div>`).join('') : '<div class="empty-note">No violation rules configured</div>';
    rules.forEach((r) => {
      $(`#rule-del-${r.id}`)?.addEventListener('click', async () => {
        try { await api(`/api/admin/rules/${r.id}`, { method: 'DELETE' }); loadSettings(); }
        catch (e) { toast(e.message, 'error'); }
      });
    });
  }

  $('#addRuleBtn').addEventListener('click', async () => {
    const name = $('#ruleNameInput').value.trim();
    const pattern = $('#rulePatternInput').value.trim();
    const action = $('#ruleActionInput').value;
    const strikes = parseInt($('#ruleStrikesInput').value, 10) || 1;
    if (!name || !pattern) return toast('Name and pattern are required', 'error');
    try {
      await api('/api/admin/rules', { method: 'POST', body: { name, pattern, action, strikes } });
      $('#ruleNameInput').value = ''; $('#rulePatternInput').value = ''; $('#ruleStrikesInput').value = '1';
      loadSettings(); toast('Rule added', 'success');
    } catch (e) { toast(e.message, 'error'); }
  });

  $('#saveGuidelinesBtn').addEventListener('click', async () => {
    try {
      await api('/api/admin/settings', { method: 'PATCH', body: { communityGuidelines: $('#guidelinesText').value } });
      toast('Guidelines saved', 'success');
    } catch (e) { toast(e.message, 'error'); }
  });

  // ─── STAFF MANAGEMENT ───────────────────────────────────────────────────
  const PERMISSION_GROUPS = [
    { label: 'Dashboard', flags: [['dashboardView', 'View dashboard']] },
    { label: 'Reports', flags: [
      ['reportsView', 'View reports'], ['reportsIgnore', 'Ignore reports'],
      ['reportsWarn', 'Warn from report'], ['reportsDelete', 'Delete reported post'],
    ] },
    { label: 'Users', flags: [
      ['usersView', 'View users'], ['usersWarn', 'Warn users'],
      ['usersSuspend', 'Suspend users'], ['usersBan', 'Ban users'], ['usersLiftBan', 'Lift bans'],
    ] },
    { label: 'Content', flags: [['contentView', 'View content'], ['contentDelete', 'Delete content']] },
    { label: 'Trending', flags: [
      ['trendingView', 'View trending'], ['trendingBoost', 'Boost posts'], ['trendingRemove', 'Remove from trending'],
    ] },
    { label: 'Random Calls', flags: [
      ['callsView', 'View calls'], ['callsEnd', 'End calls'], ['callsRestrict', 'Restrict/watch users'],
    ] },
    { label: 'Appeals', flags: [
      ['appealsView', 'View appeals'], ['appealsApprove', 'Approve appeals'], ['appealsDeny', 'Deny appeals'],
    ] },
    { label: 'Settings', flags: [['settingsView', 'View settings'], ['settingsEdit', 'Edit settings']] },
    { label: 'Staff', flags: [['staffManage', 'Manage staff accounts']] },
  ];
  const AUDITOR_PRESET = ['dashboardView', 'reportsView', 'usersView', 'contentView', 'trendingView', 'callsView', 'appealsView', 'settingsView'];
  const roleChipColor = { master: 'red', staff: 'blue', auditor: 'purple' };

  async function loadStaff() {
    const el = $('#staffList');
    el.innerHTML = '<div class="empty-note">Loading…</div>';
    try {
      const rows = await api('/api/admin/staff');
      el.innerHTML = rows.length ? rows.map(staffCardHtml).join('') : '<div class="empty-note">No staff accounts yet</div>';
      rows.forEach((s) => {
        $(`#staff-edit-${s.id}`)?.addEventListener('click', () => openStaffDialog(s));
        $(`#staff-revoke-${s.id}`)?.addEventListener('click', () => revokeStaff(s));
      });
    } catch (e) { toast(e.message, 'error'); }
  }

  function staffCardHtml(s) {
    const permCount = Object.keys(s.admin_permissions || {}).length;
    const isSelf = me && me.id === s.id;
    return `
      <div class="user-card">
        <div class="avatar">${initials(s.username)}</div>
        <div class="info">
          <div class="name">${escapeHtml(s.username)} ${isSelf ? '<span class="chip blue">You</span>' : ''}</div>
          <div class="email">${escapeHtml(s.email)}</div>
          <div class="chips">
            <span class="chip ${roleChipColor[s.admin_role] || ''}">${escapeHtml(s.admin_role || 'staff')}</span>
            ${s.admin_role !== 'master' ? `<span class="chip">${permCount} permission${permCount === 1 ? '' : 's'}</span>` : ''}
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:6px">
          <button class="btn btn-outline" id="staff-edit-${s.id}" style="font-size:11px">Edit</button>
          ${!isSelf ? `<button class="btn btn-red" id="staff-revoke-${s.id}" style="font-size:11px">Revoke</button>` : ''}
        </div>
      </div>`;
  }

  function openStaffDialog(existing) {
    const isMaster = me?.admin_role === 'master';
    const perms = existing?.admin_permissions || {};
    const role = existing?.admin_role || 'staff';
    openDialog(`
      <div class="title">${existing ? 'Edit Staff Member' : 'Add Staff Member'}</div>
      <div class="body">
        <label class="field-label">Email</label>
        <input type="email" id="stEmail" ${existing ? 'readonly' : ''} value="${existing ? escapeHtml(existing.email) : ''}" placeholder="staff@example.com" />
        ${!existing ? `
        <p style="font-size:11px;color:var(--text-lo);margin:6px 0 12px">If this email doesn't have an account yet, also fill in a username and temporary password to create one.</p>
        <label class="field-label">Username (new account only)</label>
        <input type="text" id="stUsername" placeholder="username" />
        <label class="field-label">Temporary Password (new account only)</label>
        <input type="password" id="stPassword" placeholder="password" />` : ''}
        <label class="field-label" style="margin-top:12px">Role</label>
        <select id="stRole" style="width:100%;padding:10px;border:1px solid #ddd;border-radius:8px;margin-bottom:12px">
          <option value="staff" ${role === 'staff' ? 'selected' : ''}>Staff (custom permissions)</option>
          <option value="auditor" ${role === 'auditor' ? 'selected' : ''}>Auditor (read-only)</option>
          ${isMaster ? `<option value="master" ${role === 'master' ? 'selected' : ''}>Master (full access)</option>` : ''}
        </select>
        <div id="stPermsWrap">
          <label class="field-label">Permissions</label>
          <div class="perm-grid" id="stPerms">
            ${PERMISSION_GROUPS.map((g) => `
              <div class="perm-group">
                <div class="perm-group-label">${g.label}</div>
                ${g.flags.map(([key, label]) => `
                  <label class="perm-check"><input type="checkbox" data-perm="${key}" ${perms[key] ? 'checked' : ''} /> ${label}</label>
                `).join('')}
              </div>`).join('')}
          </div>
        </div>
      </div>
      <div class="actions">
        <button class="btn btn-outline" id="stCancel">Cancel</button>
        <button class="btn btn-primary" id="stSave">${existing ? 'Save Changes' : 'Add Staff'}</button>
      </div>`, true);

    const roleSelect = $('#stRole');
    const permsWrap = $('#stPermsWrap');
    const applyRoleUI = () => {
      permsWrap.classList.toggle('hidden', roleSelect.value === 'master');
      if (roleSelect.value === 'auditor' && !existing) {
        $$('#stPerms input[type=checkbox]').forEach((cb) => { cb.checked = AUDITOR_PRESET.includes(cb.dataset.perm); });
      }
    };
    roleSelect.addEventListener('change', applyRoleUI);
    applyRoleUI();

    $('#stCancel').addEventListener('click', closeDialog);
    $('#stSave').addEventListener('click', async () => {
      const permissions = {};
      $$('#stPerms input[type=checkbox]').forEach((cb) => { if (cb.checked) permissions[cb.dataset.perm] = true; });
      const payload = { role: roleSelect.value, permissions };
      try {
        if (existing) {
          await api(`/api/admin/staff/${existing.id}`, { method: 'PATCH', body: payload });
          toast('Staff member updated', 'success');
        } else {
          const email = $('#stEmail').value.trim();
          if (!email) return toast('Email is required', 'error');
          payload.email = email;
          payload.username = $('#stUsername').value.trim();
          payload.password = $('#stPassword').value;
          await api('/api/admin/staff', { method: 'POST', body: payload });
          toast('Staff member added', 'success');
        }
        closeDialog(); loadStaff();
      } catch (e) { toast(e.message, 'error'); }
    });
  }

  $('#addStaffBtn').addEventListener('click', () => openStaffDialog(null));

  function revokeStaff(s) {
    openDialog(`
      <div class="title">Revoke admin access?</div>
      <div class="body">This removes ${escapeHtml(s.username)}'s admin access. Their regular account is unaffected.</div>
      <div class="actions">
        <button class="btn btn-outline" id="rsCancel">Cancel</button>
        <button class="btn btn-red" id="rsConfirm">Revoke</button>
      </div>`);
    $('#rsCancel').addEventListener('click', closeDialog);
    $('#rsConfirm').addEventListener('click', async () => {
      try { await api(`/api/admin/staff/${s.id}`, { method: 'DELETE' }); toast('Admin access revoked', 'success'); closeDialog(); loadStaff(); }
      catch (e) { toast(e.message, 'error'); }
    });
  }

  // ─── AUDIT LOG ──────────────────────────────────────────────────────────
  async function loadAuditLog(page = 1) {
    const el = $('#auditList');
    el.innerHTML = '<div class="empty-note">Loading…</div>';
    try {
      const { result, total, pageSize } = await api(`/api/admin/audit-log?page=${page}&pageSize=50`);
      el.innerHTML = result.length ? result.map(auditRowHtml).join('') : '<div class="empty-note">No activity recorded yet</div>';
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      $('#auditPager').innerHTML = `
        <button class="btn btn-outline" id="auditPrev" ${page <= 1 ? 'disabled' : ''}>Prev</button>
        <span style="align-self:center;font-size:12px;color:var(--text-lo)">Page ${page} of ${totalPages}</span>
        <button class="btn btn-outline" id="auditNext" ${page >= totalPages ? 'disabled' : ''}>Next</button>`;
      $('#auditPrev')?.addEventListener('click', () => loadAuditLog(page - 1));
      $('#auditNext')?.addEventListener('click', () => loadAuditLog(page + 1));
    } catch (e) { toast(e.message, 'error'); }
  }

  function auditRowHtml(a) {
    const meta = a.meta ? (typeof a.meta === 'string' ? a.meta : JSON.stringify(a.meta)) : '';
    return `
      <div class="rule-card">
        <div class="icon" style="background:var(--primary)"><i class="fas fa-clipboard-list"></i></div>
        <div class="body">
          <div class="name">${escapeHtml(a.actor_name || 'Unknown')} — ${escapeHtml(a.action)}</div>
          ${a.target_type ? `<div class="pattern">${escapeHtml(a.target_type)}${a.target_id ? ' · ' + escapeHtml(a.target_id) : ''}</div>` : ''}
          ${meta ? `<div class="pattern">${escapeHtml(meta)}</div>` : ''}
          <div class="meta">${fmtDate(a.created_at)}</div>
        </div>
      </div>`;
  }

  // ─── BOOT ─────────────────────────────────────────────────────────────
  if (token) loadMeAndStart();
})();
