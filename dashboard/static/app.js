/* ===== HotelOS Dashboard ===== */
const roomsFloor1 = document.getElementById('rooms-floor1');
const roomsFloor2 = document.getElementById('rooms-floor2');
const roomsFloor3 = document.getElementById('rooms-floor3');
const ordersList = document.getElementById('orders-list');
const issuesList = document.getElementById('issues-list');
const log = document.getElementById('event-log');
const statusBadge = document.getElementById('status');
const toast = document.getElementById('toast');
const clockEl = document.getElementById('clock');

let token = null;
let currentUser = { username: 'admin', role: 'admin', role_label: 'Manager', display_name: 'Admin', initials: 'A' };
let lastState = { rooms: {}, orders: {}, cleaning_requests: {}, issues: {}, guests: {} };
let checkinHistory = [];
let checkoutHistory = [];
let currentIssueFilter = 'all';
let checkoutRoomOptions = [];
let selectedCheckoutRoomId = '';
let guestSearchQuery = '';
let checkinRoomLock = null;
let checkinRoomLockPendingNav = false;
let orderRoomOptions = [];
let cleaningRoomOptions = [];
let guestManagementRows = [];
let guestManagementLoaded = false;
let guestStatusFilter = 'all';
let hkRestockArchive = JSON.parse(localStorage.getItem('hotelOS_hk_restock_archive') || '[]');
let hkLostArchive = JSON.parse(localStorage.getItem('hotelOS_hk_lost_archive') || '[]');
let cleaningArchive = JSON.parse(localStorage.getItem('hotelOS_cleaning_archive') || '[]');
let selectedGuestRating = 0;
let audioCtx = null;
let alertsEnabled = localStorage.getItem('hotelOS_alerts_enabled') === '1';
let notifiedOrderStates = {};
let recentNotificationKeys = {};

const ICONS = {
    hotel: 'building-2',
    dashboard: 'layout-dashboard',
    checkin: 'concierge-bell',
    checkout: 'door-open',
    guests: 'users',
    lost: 'luggage',
    frontdesk: 'building-2',
    stay: 'info',
    roomService: 'utensils',
    kitchen: 'chef-hat',
    delivery: 'truck',
    cleaning: 'spray-can',
    archive: 'archive',
    supplies: 'package',
    maintenance: 'wrench',
    success: 'circle-check',
    room: 'bed',
    taxi: 'car-taxi-front',
    default: 'circle'
};

function iconHtml(name, className = 'ui-icon') {
    return `<i data-lucide="${name || ICONS.default}" class="${className}" aria-hidden="true"></i>`;
}

function refreshUiIcons() {
    if (!window.lucide) return;
    try {
        lucide.createIcons({ attrs: { 'stroke-width': 2, 'aria-hidden': 'true' } });
    } catch (_) {}
}

const MODAL_ICON_MAP = {
    '✅': 'circle-check',
    '❌': 'circle-x',
    '⚠️': 'triangle-alert',
    '❓': 'circle-help',
    '🏨': 'building-2',
    '⭐': 'star',
    '👤': 'user-round',
    '🧳': 'luggage',
    '🧾': 'receipt-text',
    '🔧': 'wrench',
    '🧹': 'spray-can',
    '⏰': 'alarm-clock',
    '🚕': 'car-taxi-front',
    '🧖': 'sparkles',
    '👶': 'baby',
    '🍽️': 'utensils',
    '📦': 'package',
    '✨': 'sparkles'
};

function modalIconHtml(icon) {
    const raw = String(icon || '');
    if (raw.includes('data-lucide') || raw.includes('<svg')) return raw;
    return iconHtml(MODAL_ICON_MAP[raw] || raw || ICONS.success, 'modal-icon-svg');
}

function storedToken() {
    return sessionStorage.getItem('hotelOS_token') || localStorage.getItem('hotelOS_token') || token;
}

function authHeaders(extra = {}) {
    const headers = { ...extra };
    const t = storedToken();
    if (t) headers.Authorization = `Bearer ${t}`;
    return headers;
}

const TAB_TITLES = {
    overview: ['Admin Dashboard', 'Hotel analytics and guest overview'],
    checkin: ['Reception Check-In', 'Register new guests'],
    checkout: ['Reception Check-Out', 'Guest departure & billing'],
    guests: ['Guests', 'Current hotel guests'],
    'stay-status': ['Stay Status', 'Checkout request, invoice status, and rating'],
    'room-service': ['Room Service', 'Menu orders & room order queue'],
    kitchen: ['Kitchen', 'Prepare room-service food orders'],
    delivery: ['Delivery', 'Courier pickup and room delivery'],
    'cleaning-service': ['In-Room Cleaning Queue', 'Guest cleaning requests for housekeeping'],
    'cleaning-archive': ['Cleaning Archive', 'Completed in-room cleaning requests'],
    housekeeping: ['Housekeeping', 'Post-checkout room cleaning'],
    'hk-supplies': ['Room Supplies', 'Missing items and restock requests'],
    'hk-lost-found': ['Lost Items', 'Found guest items sent to Reception'],
    'hk-archive': ['Housekeeping Archive', 'Completed room cleaning work'],
    maintenance: ['Maintenance', 'Assigned issue queue'],
    resolve: ['Resolve Issues', 'Mark issues as fixed'],
    'lost-found': ['Lost & Found', 'Items found by Housekeeping after checkout'],
    frontdesk: ['Front Desk Approvals', 'Stay extension and checkout requests'],
};

const ROLE_TABS = {
    admin: ['overview', 'guests', 'lost-found'],
    reception: ['overview', 'checkin', 'checkout', 'guests', 'lost-found', 'frontdesk'],
    guest: ['stay-status', 'room-service'],
    room_service: ['room-service'],
    kitchen: ['kitchen'],
    courier: ['delivery'],
    housekeeping: ['cleaning-service', 'cleaning-archive', 'housekeeping', 'hk-supplies', 'hk-lost-found', 'hk-archive'],
    maintenance: ['maintenance', 'resolve'],
};

// Clock
function updateClock() { const n = new Date(); clockEl.textContent = n.toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric',year:'numeric'}) + ' • ' + n.toLocaleTimeString(); }
setInterval(updateClock, 1000); updateClock();

/** Local checkout time with timezone offset (12:00 PM rule uses hotel-local clock). */
function checkoutTimestamp() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const off = -d.getTimezoneOffset();
    const sign = off >= 0 ? '+' : '-';
    const oh = pad(Math.floor(Math.abs(off) / 60));
    const om = pad(Math.abs(off) % 60);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${oh}:${om}`;
}

function findRoom(roomId) {
    const id = String(roomId);
    if (!lastState || !lastState.rooms) return null;
    return lastState.rooms[id] || Object.values(lastState.rooms).find(r => String(r.room_id) === id) || null;
}

function setCheckinFieldLocked(name, locked) {
    const field = document.querySelector(`#form-checkin [name=${name}]`);
    if (!field) return;
    field.disabled = locked;
    const group = field.closest('.form-group');
    if (group) group.classList.toggle('locked', locked);
}

function unlockCheckinRoomFields() {
    checkinRoomLock = null;
    checkinRoomLockPendingNav = false;
    ['room_type', 'floor_pref', 'proximity_pref'].forEach(name => setCheckinFieldLocked(name, false));
    const requestedRoom = document.getElementById('checkin-requested-room');
    if (requestedRoom) requestedRoom.value = '';
}

function applyCheckinRoomLock(room) {
    if (!room) return;
    checkinRoomLock = room;
    const requestedRoom = document.getElementById('checkin-requested-room');
    const roomType = document.querySelector('#form-checkin [name=room_type]');
    const floor = document.querySelector('#form-checkin [name=floor_pref]');
    const proximity = document.querySelector('#form-checkin [name=proximity_pref]');
    if (requestedRoom) requestedRoom.value = room.room_id;
    if (roomType) roomType.value = room.room_type;
    if (floor) floor.value = room.floor;
    if (proximity) proximity.value = room.near_elevator ? 'elevator' : 'stairs';
    ['room_type', 'floor_pref', 'proximity_pref'].forEach(name => setCheckinFieldLocked(name, true));
}

function startCheckinFromRoom(roomId) {
    const room = findRoom(roomId);
    if (!room || room.status !== 'Ready') {
        showToast('This room is not available for check-in', true);
        return;
    }
    checkinRoomLock = room;
    checkinRoomLockPendingNav = true;
    hideModal();
    document.querySelector('[data-tab=checkin]').click();
    setTimeout(() => applyCheckinRoomLock(room), 0);
}

function allowedTabsForCurrentUser() {
    return ROLE_TABS[currentUser.role] || ROLE_TABS.admin;
}

function tabFromLocationHash() {
    const tab = String(window.location.hash || '').replace(/^#/, '');
    return tab || '';
}

function syncTabHash(tab) {
    if (!tab) return;
    const nextHash = `#${tab}`;
    if (window.location.hash === nextHash) return;
    history.replaceState(null, '', nextHash);
}

function activeTabStorageKey(role = currentUser.role) {
    return `hotelOS_active_tab_${role || 'default'}`;
}

function rememberActiveTab(tab) {
    if (!tab) return;
    try { localStorage.setItem(activeTabStorageKey(), tab); } catch (_) {}
}

function rememberedActiveTab(allowed) {
    try {
        const tab = localStorage.getItem(activeTabStorageKey());
        return allowed.includes(tab) ? tab : '';
    } catch (_) {
        return '';
    }
}

function activateTab(item, options = {}) {
    if (!item || item.style.display === 'none') return;
    document.querySelectorAll('.nav-item').forEach(i => i.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
    item.classList.add('active');
    document.getElementById('tab-' + item.dataset.tab).classList.add('active');
    if (options.syncHash !== false) syncTabHash(item.dataset.tab);
    if (options.remember !== false) rememberActiveTab(item.dataset.tab);
    let t = TAB_TITLES[item.dataset.tab] || ['', ''];
    if (item.dataset.tab === 'room-service' && currentUser.role === 'guest') {
        t = ['Guest Order', 'Order food, minibar, amenities, and hotel services'];
    }
    if (item.dataset.tab === 'overview' && currentUser.role === 'reception') {
        t = ['Reception Dashboard', 'Room availability and check-in board'];
    }
    if (item.dataset.tab === 'overview' && currentUser.role === 'admin') {
        t = ['Admin Dashboard', 'Hotel analytics and guest overview'];
    }
    if (item.dataset.tab === 'room-service' && currentUser.role === 'room_service') {
        t = ['Guest Services Desk', 'Non-food requests routed to the right department'];
    }
    document.getElementById('page-title').textContent = t[0];
    document.getElementById('page-subtitle').textContent = t[1];
    if (item.dataset.tab === 'checkin') {
        if (checkinRoomLock && checkinRoomLockPendingNav) {
            setTimeout(() => applyCheckinRoomLock(checkinRoomLock), 0);
            checkinRoomLockPendingNav = false;
        } else {
            unlockCheckinRoomFields();
        }
    } else {
        unlockCheckinRoomFields();
    }
    if (lastState) render(lastState);
    renderMenu(); renderCart();
}

function applyRoleAccess() {
    const allowed = allowedTabsForCurrentUser();
    document.body.className = document.body.className
        .split(/\s+/)
        .filter(cls => cls && !cls.startsWith('role-'))
        .concat(`role-${currentUser.role}`)
        .join(' ');
    document.querySelector('.user-name').textContent = currentUser.display_name || 'Admin';
    document.querySelector('.user-role').textContent = currentUser.role_label || 'Manager';
    document.querySelector('.user-avatar').textContent = currentUser.initials || 'A';
    document.querySelectorAll('.nav-item').forEach(item => {
        item.style.display = allowed.includes(item.dataset.tab) ? '' : 'none';
    });
    const isReception = currentUser.role === 'reception';
    document.getElementById('room-status-card')?.classList.toggle('hidden', false);
    document.getElementById('overview-ops-grid')?.classList.toggle('hidden', isReception);
    document.getElementById('overview-activity-card')?.classList.toggle('hidden', isReception);
    applyRoomServiceRoleView();
    applyMaintenanceRoleView();
    applyCleaningRoleView();
    updateAlertsButton();
    const hashTab = tabFromLocationHash();
    const hashItem = hashTab && allowed.includes(hashTab) ? document.querySelector(`[data-tab="${hashTab}"]`) : null;
    const storedTab = rememberedActiveTab(allowed);
    const storedItem = storedTab ? document.querySelector(`[data-tab="${storedTab}"]`) : null;
    const active = document.querySelector('.nav-item.active');
    const activeAllowed = active && allowed.includes(active.dataset.tab) && active.style.display !== 'none';
    const nextItem = hashItem || storedItem || (activeAllowed ? active : document.querySelector(`[data-tab="${allowed[0]}"]`));
    activateTab(nextItem);
    refreshGuestManagement();
}

function roleCanReceiveAlerts() {
    return ['admin', 'reception', 'kitchen', 'courier', 'room_service', 'housekeeping', 'maintenance', 'guest'].includes(currentUser.role);
}

function updateAlertsButton() {
    const btn = document.getElementById('enable-alerts-btn');
    if (!btn) return;
    btn.classList.toggle('hidden', !roleCanReceiveAlerts());
    btn.classList.toggle('enabled', alertsEnabled);
    btn.innerHTML = `${iconHtml('bell', 'alert-button-icon')} ${alertsEnabled ? 'Alerts On' : 'Enable Alerts'}`;
    refreshUiIcons();
}

function unlockAudio() {
    try {
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (!AudioContext) return;
        if (!audioCtx) audioCtx = new AudioContext();
        if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch (_) {}
}

async function enableRoleAlerts() {
    alertsEnabled = true;
    localStorage.setItem('hotelOS_alerts_enabled', '1');
    unlockAudio();
    if ('Notification' in window && Notification.permission === 'default') {
        try { await Notification.requestPermission(); } catch (_) {}
    }
    updateAlertsButton();
    pushOpsNotification('Alerts enabled', 'New work notifications are active for this workstation.', currentUser.role, false);
}

document.getElementById('enable-alerts-btn')?.addEventListener('click', enableRoleAlerts);

function applyRoomServiceRoleView() {
    const roomServiceTab = document.getElementById('tab-room-service');
    const orderFormCard = document.getElementById('form-order')?.closest('.card');
    const queueCard = document.getElementById('order-queue-list')?.closest('.card');
    const roomSearchGroup = document.getElementById('order-room-search')?.closest('.form-group');
    const roomSelectGroup = document.getElementById('order-room-select')?.closest('.form-group');
    if (!orderFormCard || !queueCard) return;
    roomServiceTab?.classList.toggle('guest-mode', currentUser.role === 'guest');
    if (currentUser.role === 'guest') {
        orderFormCard.style.display = '';
        queueCard.style.display = 'none';
        if (roomSearchGroup) roomSearchGroup.style.display = 'none';
        if (roomSelectGroup) roomSelectGroup.style.display = currentUser.room_id ? 'none' : '';
    } else if (currentUser.role === 'room_service') {
        orderFormCard.style.display = 'none';
        queueCard.style.display = '';
        if (roomSearchGroup) roomSearchGroup.style.display = '';
        if (roomSelectGroup) roomSelectGroup.style.display = '';
    } else {
        orderFormCard.style.display = 'none';
        queueCard.style.display = '';
        if (roomSearchGroup) roomSearchGroup.style.display = '';
        if (roomSelectGroup) roomSelectGroup.style.display = '';
    }
    renderGuestServiceHero();
}

function applyMaintenanceRoleView() {
    const reportCard = document.getElementById('maintenance-report-card');
    if (!reportCard) return;
    reportCard.style.display = currentUser.role === 'maintenance' ? 'none' : '';
}

function applyCleaningRoleView() {
    const requestCard = document.getElementById('cleaning-request-card');
    const cleaningTab = document.getElementById('tab-cleaning-service');
    if (!requestCard) return;
    const staffQueueOnly = currentUser.role === 'housekeeping';
    requestCard.style.display = staffQueueOnly ? 'none' : '';
    cleaningTab?.classList.toggle('staff-queue-only', staffQueueOnly);
}

function renderGuestServiceHero() {
    const hero = document.getElementById('guest-service-hero');
    if (!hero) return;
    if (currentUser.role !== 'guest') {
        hero.classList.add('hidden');
        hero.innerHTML = '';
        renderGuestStayStatus();
        return;
    }
    hero.classList.remove('hidden');
    const roomLabel = currentUser.room_id ? `Room ${currentUser.room_id}` : 'Room linked';
    hero.innerHTML = `<div class="guest-service-title">
            <div class="guest-welcome">
                <span class="guest-avatar">G</span>
                <div>
                    <h4>Welcome, ${escapeHtml(currentUser.display_name || 'Guest')}</h4>
                    <p>Your orders are linked to your room automatically.</p>
                </div>
            </div>
            <span class="guest-room-pill">${escapeHtml(roomLabel)}</span>
        </div>
        <div class="guest-service-chips">
            <button type="button" class="guest-service-chip" onclick="showCategory('food', document.querySelector('[data-cat=food]'))"><span>${iconHtml('utensils')}</span><strong>Order food</strong><small>Sent to Kitchen</small></button>
            <button type="button" class="guest-service-chip" onclick="openGuestServiceItem('room_cleaning')"><span>${iconHtml('spray-can')}</span><strong>Cleaning</strong><small>Request room cleaning</small></button>
            <button type="button" class="guest-service-chip" onclick="openGuestServiceItem('maintenance_issue')"><span>${iconHtml('wrench')}</span><strong>Maintenance</strong><small>Report room issue</small></button>
            <button type="button" class="guest-service-chip" onclick="openGuestServiceItem('taxi')"><span>${iconHtml('car-taxi-front')}</span><strong>Taxi</strong><small>Airport or city quote</small></button>
        </div>`;
    refreshUiIcons();
    renderGuestStayStatus();
}

function findGuestCheckoutIntent() {
    if (!lastState || !currentUser.room_id) return null;
    return Object.values(lastState.orders || {})
        .filter(order => String(order.room_id) === String(currentUser.room_id))
        .filter(order => (order.items || []).some(item => item.name === 'checkout_request'))
        .sort((a, b) => String(a.order_id || '').localeCompare(String(b.order_id || '')))
        .pop() || null;
}

function findGuestExtendStayRequest() {
    if (!lastState || !currentUser.room_id) return null;
    return Object.values(lastState.orders || {})
        .filter(order => String(order.room_id) === String(currentUser.room_id))
        .filter(order => (order.items || []).some(item => item.name === 'extend_stay_request'))
        .sort((a, b) => String(a.order_id || '').localeCompare(String(b.order_id || '')))
        .pop() || null;
}

function currentGuestDetails() {
    if (!lastState || !currentUser.room_id) return {};
    return (lastState.guest_details || {})[String(currentUser.room_id)] || {};
}

function extractExtendNights(order) {
    const note = (order?.items || []).map(item => item.note || '').join(' ');
    const match = note.match(/EXTEND_NIGHTS=(\d+)/);
    return match ? Math.max(1, parseInt(match[1], 10) || 1) : 1;
}

function renderGuestStayStatus() {
    const card = document.getElementById('guest-stay-status');
    if (!card) return;
    if (currentUser.role !== 'guest') {
        card.classList.add('hidden');
        card.innerHTML = '';
        return;
    }
    const postStay = Boolean(currentUser.post_stay);
    const roomLabel = currentUser.room_id ? `Room ${currentUser.room_id}` : 'Room linked';
    const details = currentGuestDetails();
    const nights = details.nights || '—';
    const extendRequest = findGuestExtendStayRequest();
    const hasExtendRequest = Boolean(extendRequest);
    const requestedNights = hasExtendRequest ? extractExtendNights(extendRequest) : 1;
    const now = new Date();
    const afterNoon = now.getHours() >= 12;
    const lateClass = afterNoon ? 'late' : 'standard';
    const lateCopy = afterNoon
        ? 'It is past 12:00 PM. A fixed $50 late checkout fee is added to the final invoice unless Reception waives it at checkout.'
        : 'Before 12:00 PM: no late checkout fee is added if Reception completes checkout before noon.';
    card.classList.remove('hidden');
    card.innerHTML = `<div class="stay-status-head"><span>${iconHtml('info', 'inline-icon')}</span><strong>Stay Status</strong></div>
        <div class="stay-room-status">
            <strong>${postStay ? `${iconHtml('lock', 'inline-icon')} Stay closed` : `${iconHtml('circle-check', 'inline-icon')} ${escapeHtml(roomLabel)} checked in`}</strong>
            <span>${escapeHtml(currentUser.display_name || 'Guest')} · ${escapeHtml(nights)} night${String(nights) === '1' ? '' : 's'}</span>
        </div>
        <div class="stay-late-note ${lateClass}">${escapeHtml(lateCopy)}</div>
        <div class="guest-stay-actions">
            <div class="stay-extension-box">
                <div>
                    <strong>Stay Extension</strong>
                    <p>Need extra nights? Reception approves the request first, then the final checkout bill uses the updated nights total.</p>
                </div>
                <button type="button" class="step-action" onclick="openExtendStayModal()" ${hasExtendRequest || postStay ? 'disabled' : ''}>${hasExtendRequest ? `Requested +${requestedNights}` : '+ Extend stay'}</button>
            </div>
            <div class="stay-extension-box feedback-box">
                <div>
                    <strong>Feedback & Rating</strong>
                    <p>Choose stars, write your comment, then submit. Selecting stars will not close the form.</p>
                </div>
                <button type="button" class="step-action secondary" onclick="openGuestRating()">★ Rating</button>
            </div>
        </div>`;
}

function openExtendStayModal() {
    if (findGuestExtendStayRequest()) {
        return showModal('circle-check', 'Extension Already Requested', '<p>Your stay extension request is waiting for Reception approval.</p>');
    }
    showModal('moon', 'Request Extra Night', `<p style="margin-bottom:14px;color:#64748b">Choose how many additional nights you want to request. Reception must approve before it is added to your bill.</p>
        <div class="form-group">
            <label>Additional nights</label>
            <input id="extend-stay-nights" type="number" min="1" max="30" value="1" style="width:100%;padding:12px;border:1.5px solid #e5e7eb;border-radius:8px;font-size:14px">
        </div>
        <button type="button" class="btn btn-primary btn-full" style="margin-top:14px" onclick="sendGuestExtendStayRequest()">Send Request</button>`);
}

async function sendGuestExtendStayRequest() {
    if (currentUser.role !== 'guest' || !currentUser.room_id) return showToast('Guest room is not linked', true);
    const existing = findGuestExtendStayRequest();
    if (existing) return showModal('circle-check', 'Extension Already Requested', '<p>Your stay extension request is waiting for Reception approval.</p>');
    const input = document.getElementById('extend-stay-nights');
    const nights = Math.max(1, Math.min(30, parseInt(input?.value, 10) || 1));
    const note = `EXTEND_NIGHTS=${nights}; Guest requests ${nights} additional night${nights === 1 ? '' : 's'}. Reception approval required before billing.`;
    const res = await apiPost('/api/order', {
        room_id: parseInt(currentUser.room_id, 10),
        items: [{ name: 'extend_stay_request', qty: 1, note }],
        actor: currentUser.role_label || currentUser.display_name || 'Guest',
        actor_role: currentUser.role,
        guest_room_id: currentUser.room_id,
        guest_id: currentUser.guest_id,
    });
    if (!res) return;
    if (lastState) {
        if (!lastState.orders) lastState.orders = {};
        lastState.orders[res.order_id] = res;
        render(lastState);
    }
    showModal('moon', 'Extension Request Sent', `<div class="extension-request-sent">
        <div class="extension-badge">Front Desk Approval</div>
        <h4>Reception received your request</h4>
        <p>You asked to add <strong>${nights}</strong> night${nights === 1 ? '' : 's'}. Your bill changes only after Reception approves it.</p>
        <div class="extension-summary"><span>Request</span><strong>${escapeHtml(res.order_id)}</strong></div>
        <div class="extension-summary"><span>Room</span><strong>${escapeHtml(String(res.room_id))}</strong></div>
    </div>`);
}

async function sendGuestCheckoutIntent(timing = 'today') {
    if (currentUser.role !== 'guest' || !currentUser.room_id) return showToast('Guest room is not linked', true);
    const existing = findGuestCheckoutIntent();
    if (existing) {
        return showModal('circle-check', 'Front Desk Already Notified', `<p>Your checkout request is already in the guest-services queue.</p><div class="detail-row"><span>Request</span><strong>${escapeHtml(existing.order_id)}</strong></div>`);
    }
    const afterNoon = new Date().getHours() >= 12;
    const note = timing === 'tomorrow'
        ? 'Guest plans to leave tomorrow. Reception should prepare checkout and confirm invoice timing.'
        : afterNoon
            ? 'Guest is leaving after 12:00 PM. Apply fixed $50 late checkout fee unless Reception waives it during final checkout.'
            : 'Guest is leaving before 12:00 PM. Reception should prepare final checkout.';
    const res = await apiPost('/api/order', {
        room_id: parseInt(currentUser.room_id, 10),
        items: [{ name: 'checkout_request', qty: 1, note }],
        actor: currentUser.role_label || currentUser.display_name || 'Guest',
        actor_role: currentUser.role,
        guest_room_id: currentUser.room_id,
        guest_id: currentUser.guest_id,
    });
    if (!res) return;
    if (lastState) {
        if (!lastState.orders) lastState.orders = {};
        lastState.orders[res.order_id] = res;
        render(lastState);
    }
    showModal('building-2', 'Front Desk Notified', `<p>Your checkout request was sent to Reception.</p>
        <div class="detail-row"><span>Request</span><strong>${escapeHtml(res.order_id)}</strong></div>
        <div class="detail-row"><span>Room</span><strong>${escapeHtml(String(res.room_id))}</strong></div>
        <p class="section-note">${timing === 'tomorrow' ? 'Reception sees this as a tomorrow departure notice.' : 'Reception will complete the official checkout and generate the final bill.'} After 12:00 PM the $50 late checkout fee is pre-filled on the bill, with Reception able to waive/change it.</p>`);
}

function openGuestRating() {
    selectedGuestRating = 0;
    showModal('star', 'Stay Feedback', `<p style="margin-bottom:14px;color:#64748b">Your rating is collected after Reception settles the invoice.</p>
        <div class="rating-buttons">
            ${[1,2,3,4,5].map(n => `<button type="button" data-rating="${n}" onclick="selectGuestRating(${n})">${n} ★</button>`).join('')}
        </div>
        <textarea id="guest-rating-note" placeholder="Write what went well or what should be improved" style="width:100%;margin-top:12px;padding:12px;border:1.5px solid #e5e7eb;border-radius:8px;min-height:90px;font-family:inherit"></textarea>
        <button type="button" class="btn btn-primary btn-full" style="margin-top:12px" onclick="submitGuestRating()">Submit Feedback</button>`);
}

function selectGuestRating(score) {
    selectedGuestRating = score;
    document.querySelectorAll('.rating-buttons button').forEach(btn => {
        btn.classList.toggle('selected', Number(btn.dataset.rating) <= score);
    });
}

function submitGuestRating() {
    if (!selectedGuestRating) return showToast('Select a star rating first', true);
    const note = document.getElementById('guest-rating-note')?.value || '';
    showModal('circle-check', 'Thank You', `<p>Your ${selectedGuestRating}-star feedback is saved for the hotel team.</p>${note ? `<p class="section-note">${escapeHtml(note)}</p>` : ''}`);
}

// Tabs
document.querySelectorAll('.nav-item').forEach(item => {
    item.addEventListener('click', () => activateTab(item));
});

// Modal
function showModal(icon, title, body) {
    document.getElementById('modal-icon').innerHTML = modalIconHtml(icon);
    document.getElementById('modal-title').textContent = title;
    document.getElementById('modal-body').innerHTML = body;
    document.getElementById('modal-overlay').classList.remove('hidden');
    refreshUiIcons();
}
function hideModal() { document.getElementById('modal-overlay').classList.add('hidden'); document.getElementById('modal-ok').style.display=''; }
document.getElementById('modal-close').addEventListener('click', hideModal);
document.getElementById('modal-ok').addEventListener('click', hideModal);
document.getElementById('modal-overlay').addEventListener('click', e => { if(e.target===e.currentTarget) hideModal(); });

// Toast
function showToast(msg, err=false) { toast.textContent=msg; toast.classList.toggle('error',err); toast.classList.add('show'); setTimeout(()=>toast.classList.remove('show'),3000); }

function formatCheckoutTime(iso) {
    if (!iso) return '—';
    try {
        return new Date(iso).toLocaleString('en-US', {
            month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true,
        });
    } catch (_) { return iso; }
}

function formatCheckoutPreviewHtml(preview) {
    if (!preview || !preview.bill) {
        return `<p style="margin:14px 0 0;color:var(--text-secondary)">This will check out the guest and generate the final bill.</p>`;
    }
    const bill = preview.bill;
    const late = bill.late_checkout_applied
        ? `<div class="detail-row"><span>Late checkout</span><strong>$${bill.late_checkout_fee} after 12:00 PM</strong></div>`
        : `<div class="detail-row"><span>Late checkout</span><strong style="color:var(--success)">No fee before 12:00 PM</strong></div>`;
    const stayDiscount = bill.nights_applied
        ? `<div class="detail-row"><span>Stay discount</span><strong style="color:var(--success)">-${bill.nights_discount_percent}% ($${bill.nights_discount})</strong></div>`
        : `<div class="detail-row"><span>Stay discount</span><strong>None under 7 nights</strong></div>`;
    return `<div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border)">
        <div class="detail-row"><span>Preview total</span><strong>$${bill.total}</strong></div>
        <div class="detail-row"><span>Nights</span><strong>${bill.nights}</strong></div>
        ${stayDiscount}
        ${late}
        <div class="late-fee-control">
            <label>Reception late fee override / waiver</label>
            <div class="late-fee-input-row">
                <span>$</span>
                <input id="checkout-late-fee-override" type="number" min="0" step="0.01" value="${Number(bill.late_checkout_fee || 0).toFixed(2)}">
            </div>
            <small>Use 0 to waive. This value is saved on the final invoice.</small>
        </div>
    </div>`;
}

function formatBillDetailHtml(bill, guestName, roomId) {
    const lateFee = bill.late_checkout_fee || (bill.extras_breakdown && bill.extras_breakdown['Late checkout fee']) || 0;
    const nightsLine = bill.nights_applied
        ? `<div class="detail-row"><span>Length-of-stay (${bill.nights_discount_percent}% — ${bill.nights} nights)</span><strong style="color:var(--success)">-$${bill.nights_discount}</strong></div>`
        : '';
    const vipLine = bill.vip_applied
        ? `<div class="detail-row"><span>VIP discount (${bill.vip_discount_percent}%)</span><strong style="color:var(--success)">-$${bill.vip_discount}</strong></div>`
        : '';
    const seasonalLine = bill.seasonal_applied
        ? `<div class="detail-row"><span>Seasonal discount (${bill.seasonal_discount_percent}%)</span><strong style="color:var(--success)">-$${bill.seasonal_discount}</strong></div>`
        : '';
    const lateLine = lateFee > 0
        ? `<div class="detail-row"><span>Late checkout fee</span><strong>$${lateFee}</strong></div>
           <div class="detail-row"><span>Checkout time</span><strong style="font-size:13px">${formatCheckoutTime(bill.checkout_at)} · standard 12:00 PM</strong></div>`
        : '';
    return `<div class="detail-row"><span>Guest</span><strong>${guestName || '—'}</strong></div>
        <div class="detail-row"><span>Room</span><strong>${roomId || '—'}</strong></div>
        <div class="detail-row"><span>Nights</span><strong>${bill.nights}</strong></div>
        <div class="detail-row"><span>Room charges</span><strong>$${bill.room_total}</strong></div>
        <div class="detail-row"><span>Food / room service</span><strong>$${bill.room_service_total}</strong></div>
        ${lateLine}
        <div class="detail-row"><span>Subtotal</span><strong>$${bill.subtotal}</strong></div>
        ${nightsLine}
        ${vipLine}
        ${seasonalLine}
        <div class="detail-row" style="padding-top:12px;border-top:2px solid var(--primary);font-size:16px"><span><strong>Total</strong></span><strong style="color:var(--success)">$${bill.total}</strong></div>`;
}

// API — silent=true: no error modal for optional calls
async function apiPost(path, body, silent = false) {
    try {
        const r = await fetch(path, { method: 'POST', headers: authHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(body) });
        const d = await r.json();
        if (!r.ok) {
            if (r.status === 401 && currentUser.role === 'guest') {
                sessionStorage.removeItem('hotelOS_token');
                sessionStorage.removeItem('hotelOS_user');
                localStorage.removeItem('hotelOS_token');
                localStorage.removeItem('hotelOS_user');
                showToast('Your stay has ended. Please contact reception for new access.', true);
                setTimeout(() => { window.location.href = '/guest'; }, 900);
                return null;
            }
            if (!silent) showModal('circle-x', 'Error', `<p>${d.error || d.detail || 'Failed'}</p>`);
            return null;
        }
        return d;
    } catch (e) {
        if (!silent) showModal('circle-x', 'Connection Error', `<p>${e.message}</p>`);
        return null;
    }
}

async function apiGet(path, silent = true) {
    try {
        const r = await fetch(path, { headers: authHeaders() });
        const d = await r.json();
        if (!r.ok) {
            if (!silent) showModal('circle-x', 'Error', `<p>${d.error || d.detail || 'Failed'}</p>`);
            return null;
        }
        return d;
    } catch (e) {
        if (!silent) showModal('circle-x', 'Connection Error', `<p>${e.message}</p>`);
        return null;
    }
}

async function refreshGuestManagement() {
    if (!['admin', 'reception'].includes(currentUser.role)) return;
    const rows = await apiGet('/api/guest-management');
    if (!rows) return;
    guestManagementRows = rows;
    guestManagementLoaded = true;
    if (lastState) renderGuestManagement(lastState);
}

// WebSocket
async function fetchToken() {
    token = storedToken();
    let sessionOk = false;
    try {
        const r = await fetch('/api/session', { headers: authHeaders() });
        if (r.ok) {
            const d = await r.json();
            token = d.token;
            currentUser = d.user || currentUser;
            sessionStorage.setItem('hotelOS_token', token);
            sessionStorage.setItem('hotelOS_user', JSON.stringify(currentUser));
            localStorage.removeItem('hotelOS_token');
            localStorage.removeItem('hotelOS_user');
            applyRoleAccess();
            sessionOk = true;
        }
    } catch (_) {}
    if(!token || !sessionOk){
        sessionStorage.removeItem('hotelOS_token');
        sessionStorage.removeItem('hotelOS_user');
        localStorage.removeItem('hotelOS_token');
        localStorage.removeItem('hotelOS_user');
        window.location.href='/';
        return;
    }
    connectWS();
}
function connectWS() {
    const ws = new WebSocket(`${location.protocol==='https:'?'wss':'ws'}://${location.host}/ws?token=${token}`);
    let opened = false;
    ws.onopen = () => { opened = true; statusBadge.textContent='● Online'; statusBadge.classList.add('online'); };
    ws.onmessage = (msg) => {
        const data=JSON.parse(msg.data);
        if (data.event === 'snapshot') {
            if (data.state) {
                seedNotificationState(data.state);
                lastState = data.state;
                render(data.state);
            }
            return;
        }
        if(data.event&&data.event!=='snapshot'){
            const li=document.createElement('li');
            li.textContent=`[${new Date().toLocaleTimeString()}] ${data.event}`;
            log.prepend(li);
            while(log.children.length>50)log.removeChild(log.lastChild);
            notifyRoleEvent(data.event, data.payload || {});
        }
        if(data.state){
            notifyFromStateChange(data.state);
            lastState=data.state;
            render(data.state);
        }
    };
    ws.onclose = () => {
        statusBadge.textContent='● Offline';
        statusBadge.classList.remove('online');
        if (!opened) {
            sessionStorage.removeItem('hotelOS_token');
            sessionStorage.removeItem('hotelOS_user');
            localStorage.removeItem('hotelOS_token');
            localStorage.removeItem('hotelOS_user');
            window.location.href = '/';
            return;
        }
        setTimeout(connectWS,2000);
    };
}

function seedNotificationState(state) {
    Object.values(state.orders || {}).forEach(order => {
        notifiedOrderStates[order.order_id] = order.state;
        notifiedOrderStates[`${order.order_id}:${order.state}`] = true;
    });
}

function markOrderNotification(order, fallbackState) {
    const orderId = order && order.order_id;
    if (!orderId) return false;
    const stateName = fallbackState || order.state || 'Received';
    const key = `${orderId}:${stateName}`;
    if (notifiedOrderStates[key]) return false;
    notifiedOrderStates[orderId] = stateName;
    notifiedOrderStates[key] = true;
    return true;
}

function notifyRoleEvent(eventName, payload) {
    const payloadRoom = String(payload.room_id || '');
    const guestRoom = String(currentUser.room_id || '');
    const hasTaxi = orderHasItem(payload, 'taxi');
    const hasCheckoutRequest = orderHasItem(payload, 'checkout_request');
    const hasExtendStayRequest = orderHasItem(payload, 'extend_stay_request');
    if (currentUser.role === 'kitchen' && eventName === 'order.created' && isKitchenOrder(payload) && markOrderNotification(payload, 'Received')) {
        setRoleAlert('kitchen-alert', `New kitchen order: <strong>${escapeHtml(payload.order_id)}</strong> · Room ${escapeHtml(payload.room_id)}`);
        pushOpsNotification('New kitchen order', `${payload.order_id} · Room ${payload.room_id}`, 'kitchen');
        showToast(`New kitchen order: ${payload.order_id} · Room ${payload.room_id}`);
    }
    if (currentUser.role === 'courier' && eventName === 'order.ready_for_pickup' && markOrderNotification(payload, 'Ready for pickup')) {
        setRoleAlert('delivery-alert', `Pickup ready: <strong>${escapeHtml(payload.order_id)}</strong> · Room ${escapeHtml(payload.room_id)}`);
        pushOpsNotification('Pickup ready', `${payload.order_id} · Room ${payload.room_id}`, 'courier');
        showToast(`Pickup ready: ${payload.order_id} · Room ${payload.room_id}`);
    }
    if (currentUser.role === 'room_service' && eventName === 'order.created' && !isKitchenOrder(payload) && !isFrontDeskOrder(payload) && markOrderNotification(payload, 'Received')) {
        pushOpsNotification('New service request', `${payload.order_id} · ${orderRouteLabel(payload.route)} · Room ${payload.room_id}`, 'room_service');
        showToast(`New service request: ${payload.order_id} · Room ${payload.room_id}`);
    }
    if (currentUser.role === 'reception' && eventName === 'order.created' && hasCheckoutRequest && markOrderNotification(payload, 'Received')) {
        pushOpsNotification('Guest leaving soon', `${payload.order_id} · Room ${payload.room_id}`, 'reception');
        showToast(`Guest checkout request: Room ${payload.room_id}`);
    }
    if (currentUser.role === 'reception' && eventName === 'order.created' && hasExtendStayRequest && markOrderNotification(payload, 'Received')) {
        pushOpsNotification('Stay extension request', `${payload.order_id} · Room ${payload.room_id} · +${extractExtendNights(payload)} night(s)`, 'reception');
        showToast(`Stay extension request: Room ${payload.room_id}`);
    }
    if (currentUser.role === 'guest' && payloadRoom && payloadRoom === guestRoom && eventName === 'order.out_for_delivery') {
        const body = orderInProgressMessage(payload);
        pushOpsNotification(hasTaxi ? 'Taxi request in progress' : 'Request in progress', body, 'guest');
        showToast(body);
    }
    if (currentUser.role === 'guest' && payloadRoom && payloadRoom === guestRoom && eventName === 'order.delivered') {
        const body = orderCompletedMessage(payload);
        pushOpsNotification(hasTaxi ? 'Taxi ready at hotel entrance' : 'Request complete', body, 'guest');
        showToast(body);
    }
    if (currentUser.role === 'guest' && payloadRoom && payloadRoom === guestRoom && eventName === 'cleaning.request_completed') {
        rememberCleaningArchive(payload);
        pushOpsNotification('Cleaning completed', `Room ${payload.room_id} cleaning is done.`, 'guest');
        showToast('Cleaning completed');
    }
    if (eventName === 'cleaning.request_completed') {
        rememberCleaningArchive(payload);
    }
    if (currentUser.role === 'housekeeping' && eventName === 'cleaning.request_created') {
        pushOpsNotification('New cleaning request', `${payload.request_id} · Room ${payload.room_id}`, 'housekeeping');
        showToast(`New cleaning request: ${payload.request_id}`);
    }
    if (currentUser.role === 'housekeeping' && eventName === 'order.created' && hasCheckoutRequest && markOrderNotification(payload, 'Received')) {
        pushOpsNotification('Upcoming checkout', `Room ${payload.room_id} guest notified Reception. Cleaning will start after official checkout.`, 'housekeeping');
        showToast(`Upcoming checkout: Room ${payload.room_id}`);
    }
    if (currentUser.role === 'housekeeping' && eventName === 'room.vacated') {
        pushOpsNotification('Checkout cleaning needed', `Room ${payload.room_id} is dirty after checkout.`, 'housekeeping');
        showToast(`Checkout cleaning: Room ${payload.room_id}`);
    }
    if (currentUser.role === 'admin' && eventName === 'room.vacated') {
        pushOpsNotification('Room needs cleaning', `Room ${payload.room_id} is dirty after checkout.`, 'housekeeping');
        showToast(`Room ${payload.room_id} needs cleaning`);
    }
    if (currentUser.role === 'admin' && eventName === 'room.cleaning_started') {
        pushOpsNotification('Cleaning started', `Housekeeping started Room ${payload.room_id}.`, 'housekeeping');
        showToast(`Cleaning started: Room ${payload.room_id}`);
    }
    if (currentUser.role === 'admin' && eventName === 'room.cleaned') {
        pushOpsNotification('Room ready', `Room ${payload.room_id} is clean and ready.`, 'housekeeping');
        showToast(`Room ready: ${payload.room_id}`);
    }
    if (currentUser.role === 'admin' && eventName === 'cleaning.request_completed') {
        pushOpsNotification('Guest cleaning done', `${payload.request_id} · Room ${payload.room_id}`, 'housekeeping');
        showToast(`Guest cleaning done: Room ${payload.room_id}`);
    }
    if (currentUser.role === 'admin' && eventName === 'maintenance.resolved') {
        pushOpsNotification('Maintenance resolved', `${payload.issue_id} · Room ${payload.room_id}`, 'maintenance');
        showToast(`Maintenance resolved: ${payload.issue_id}`);
    }
    if (currentUser.role === 'maintenance' && eventName === 'maintenance.reported') {
        pushOpsNotification('New maintenance issue', `${payload.issue_id} · Room ${payload.room_id} · ${payload.urgency}`, 'maintenance');
        showToast(`New issue: ${payload.issue_id}`);
    }
    if (currentUser.role === 'reception' && eventName === 'lost_found.reported') {
        const foundPlace = payload.room_id ? `Room ${payload.room_id}` : (payload.location_label || payload.location || 'Hotel area');
        pushOpsNotification('Lost item found', `${payload.item_id} · ${foundPlace}`, 'reception');
        showToast(`Lost item found: ${foundPlace}`);
    }
    if (currentUser.role === 'guest' && payloadRoom && payloadRoom === guestRoom && eventName === 'guest.checked_out') {
        currentUser.post_stay = true;
        pushOpsNotification('Checkout completed', 'Your stay is closed. Feedback mode remains available.', 'guest');
        showModal('star', 'Checkout Complete', '<p>Your stay is closed. Ordering is disabled, but you can still leave feedback for the hotel team.</p>');
        renderGuestStayStatus();
    }
    if (currentUser.role === 'guest' && payloadRoom && payloadRoom === guestRoom && eventName === 'guest.stay_extended') {
        pushOpsNotification('Stay extended', `Your stay is now ${payload.nights} night(s).`, 'guest');
        showToast(`Stay extended to ${payload.nights} nights`);
    }
}

function orderHasItem(order, prefix) {
    return (order.items || []).some(item => String(item.name || '').startsWith(prefix));
}

function orderInProgressMessage(order) {
    const route = order && order.route;
    if (route === 'concierge' && orderHasItem(order, 'taxi')) return `${order.order_id}: taxi is being arranged for pickup at the hotel entrance.`;
    if (route === 'concierge' && orderHasItem(order, 'wake_up')) return `${order.order_id}: wake-up call has been scheduled by Front Desk.`;
    if (route === 'concierge') return `${order.order_id}: Concierge is handling your request.`;
    if (route === 'spa') return `${order.order_id}: Spa reception is confirming your appointment.`;
    if (route === 'guest_relations') return `${order.order_id}: Guest Relations is arranging approved staff.`;
    if (route === 'laundry') return `${order.order_id}: Laundry is processing your request.`;
    if (route === 'minibar') return `${order.order_id}: Minibar attendant is preparing your items.`;
    if (route === 'attendant') return `${order.order_id}: Amenities attendant is bringing your items.`;
    return `${order.order_id} is coming to your room.`;
}

function orderCompletedMessage(order) {
    const route = order && order.route;
    if (route === 'concierge' && orderHasItem(order, 'taxi')) return `${order.order_id}: taxi is confirmed at the hotel front entrance.`;
    if (route === 'concierge' && orderHasItem(order, 'wake_up')) return `${order.order_id}: wake-up call is confirmed.`;
    if (route === 'concierge') return `${order.order_id}: concierge request is complete.`;
    if (route === 'spa') return `${order.order_id}: spa booking is confirmed.`;
    if (route === 'guest_relations') return `${order.order_id}: guest relations request is confirmed.`;
    if (route === 'laundry') return `${order.order_id}: laundry request is complete.`;
    if (route === 'minibar') return `${order.order_id}: minibar items have arrived.`;
    if (route === 'attendant') return `${order.order_id}: items have arrived at Room ${order.room_id}.`;
    return `${order.order_id} has arrived at Room ${order.room_id}.`;
}

function notifyFromStateChange(state) {
    const orders = Object.values(state.orders || {});
    orders.forEach(order => {
        const key = `${order.order_id}:${order.state}`;
        if (notifiedOrderStates[key]) return;
        const previousState = notifiedOrderStates[order.order_id];
        notifiedOrderStates[order.order_id] = order.state;
        notifiedOrderStates[key] = true;
        if (currentUser.role === 'kitchen' && isKitchenOrder(order) && order.state === 'Received' && previousState !== 'Received') {
            setRoleAlert('kitchen-alert', `New kitchen order: <strong>${escapeHtml(order.order_id)}</strong> · Room ${escapeHtml(order.room_id)}`);
            pushOpsNotification('New kitchen order', `${order.order_id} · Room ${order.room_id}`, 'kitchen');
        }
        if (currentUser.role === 'courier' && isKitchenOrder(order) && order.state === 'Ready for pickup' && previousState !== 'Ready for pickup') {
            setRoleAlert('delivery-alert', `Pickup ready: <strong>${escapeHtml(order.order_id)}</strong> · Room ${escapeHtml(order.room_id)}`);
            pushOpsNotification('Pickup ready', `${order.order_id} · Room ${order.room_id}`, 'courier');
        }
        if (currentUser.role === 'room_service' && !isKitchenOrder(order) && !isFrontDeskOrder(order) && order.state === 'Received' && previousState !== 'Received') {
            pushOpsNotification('New service request', `${order.order_id} · ${orderRouteLabel(order.route)} · Room ${order.room_id}`, 'room_service');
        }
        if (currentUser.role === 'housekeeping' && orderHasItem(order, 'checkout_request') && order.state === 'Received' && previousState !== 'Received') {
            pushOpsNotification('Upcoming checkout', `Room ${order.room_id} guest notified Reception.`, 'housekeeping');
        }
        if (currentUser.role === 'reception' && orderHasItem(order, 'checkout_request') && order.state === 'Received' && previousState !== 'Received') {
            pushOpsNotification('Guest leaving soon', `${order.order_id} · Room ${order.room_id}`, 'reception');
        }
        if (currentUser.role === 'reception' && orderHasItem(order, 'extend_stay_request') && order.state === 'Received' && previousState !== 'Received') {
            pushOpsNotification('Stay extension request', `${order.order_id} · Room ${order.room_id} · +${extractExtendNights(order)} night(s)`, 'reception');
        }
    });
}

function playNotificationSound() {
    if (!alertsEnabled) return;
    try {
        unlockAudio();
        if (!audioCtx) return;
        const now = audioCtx.currentTime;
        [880, 1175, 1480].forEach((freq, index) => {
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            osc.type = 'sine';
            osc.frequency.value = freq;
            gain.gain.setValueAtTime(0.001, now + index * 0.12);
            gain.gain.exponentialRampToValueAtTime(0.42, now + index * 0.12 + 0.015);
            gain.gain.exponentialRampToValueAtTime(0.001, now + index * 0.12 + 0.11);
            osc.connect(gain);
            gain.connect(audioCtx.destination);
            osc.start(now + index * 0.12);
            osc.stop(now + index * 0.12 + 0.13);
        });
    } catch (_) {}
}

function pushOpsNotification(title, body, kind = '', withSound = true) {
    const dedupeKey = `${kind}|${title}|${body}`;
    const nowMs = Date.now();
    if (recentNotificationKeys[dedupeKey] && nowMs - recentNotificationKeys[dedupeKey] < 8000) return;
    recentNotificationKeys[dedupeKey] = nowMs;
    if (withSound) playNotificationSound();
    const stack = document.getElementById('ops-notification-stack');
    if (stack) {
        const note = document.createElement('div');
        const safeKind = ['courier', 'kitchen', 'room_service', 'housekeeping', 'maintenance', 'guest', 'reception'].includes(kind) ? kind : '';
        note.className = `ops-notification ${safeKind}`;
        const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        note.innerHTML = `<button type="button" class="notify-close" aria-label="Close notification">×</button><div class="notify-title">${iconHtml('bell', 'notify-title-icon')}${escapeHtml(title)}</div><div class="notify-body">${escapeHtml(body)}</div><div class="notify-time">${escapeHtml(time)}</div>`;
        note.querySelector('.notify-close')?.addEventListener('click', () => note.remove());
        stack.prepend(note);
        refreshUiIcons();
        while (stack.children.length > 6) stack.removeChild(stack.lastChild);
    }
    if (alertsEnabled && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
        try { new Notification(`HotelOS: ${title}`, { body }); } catch (_) {}
    }
}

function setRoleAlert(id, html) {
    const alert = document.getElementById(id);
    if (!alert) return;
    alert.innerHTML = html;
    alert.classList.remove('hidden');
}

// Render
function render(state) {
    const rooms = Object.values(state.rooms||{}).map(r => ({
        ...r,
        room_id: Number(r.room_id),
        floor: Number(r.floor),
    })).sort((a,b)=>a.room_id-b.room_id);
    const roomStatus = r => (state.guests && state.guests[String(r.room_id)] && r.status === 'Ready') ? 'Occupied' : r.status;
    const clean=rooms.filter(r=>roomStatus(r)==='Ready').length, occupied=rooms.filter(r=>roomStatus(r)==='Occupied').length, dirty=rooms.filter(r=>roomStatus(r)==='Dirty'||roomStatus(r)==='Cleaning In Progress').length;
    const orders = Object.values(state.orders||{});
    const issues = Object.values(state.issues||{});
    const guests = state.guests||{};
    const cleaningRequests = Object.values(state.cleaning_requests || {});
    document.getElementById('stat-total').textContent=rooms.length;
    document.getElementById('stat-available').textContent=clean;
    document.getElementById('stat-occupied').textContent=occupied;
    document.getElementById('stat-dirty').textContent=dirty;
    const statGuests = document.getElementById('stat-guests');
    const statRequests = document.getElementById('stat-requests');
    const statMaintenance = document.getElementById('stat-maintenance');
    if (statGuests) statGuests.textContent = Object.keys(guests).length;
    if (statRequests) statRequests.textContent = orders.length + cleaningRequests.length;
    if (statMaintenance) statMaintenance.textContent = issues.length;
    renderFloor(roomsFloor1, rooms.filter(r=>r.floor===1), state);
    renderFloor(roomsFloor2, rooms.filter(r=>r.floor===2), state);
    renderFloor(roomsFloor3, rooms.filter(r=>r.floor===3), state);

    // Orders
    document.getElementById('orders-count').textContent=orders.length;
    ordersList.innerHTML = orders.length===0?'<div class="empty-state">No active orders</div>':'';
    orders.forEach(o=>{const d=document.createElement('div');d.className='order';d.innerHTML=`<div><strong>${o.order_id}</strong> · Room ${o.room_id} · ${(o.items||[]).map(i=>`${i.qty}× ${i.name}`).join(', ')} · <em>${o.state}</em> · $${o.total}</div>`;ordersList.appendChild(d);});
    renderServiceQueue(state);

    const overviewCleaningCount = document.getElementById('overview-cleaning-count');
    const overviewCleaningList = document.getElementById('overview-cleaning-list');
    if (overviewCleaningCount && overviewCleaningList) {
        overviewCleaningCount.textContent = cleaningRequests.length;
        overviewCleaningList.innerHTML = cleaningRequests.length === 0 ? '<div class="empty-state">No active cleaning requests</div>' : '';
        cleaningRequests.forEach(c => {
            const meta = CLEANING_TYPE_META[c.cleaning_type] || { title: 'Room Cleaning' };
            const d = document.createElement('div');
            d.className = 'order';
            d.innerHTML = `<div><strong>${escapeHtml(c.request_id)}</strong> · Room ${escapeHtml(c.room_id)} · ${escapeHtml(meta.title)} · <em>${escapeHtml(c.state)}</em></div>`;
            overviewCleaningList.appendChild(d);
        });
    }

    // Issues
    document.getElementById('issues-count').textContent=issues.length;
    issuesList.innerHTML = issues.length===0?'<div class="empty-state">No open issues</div>':'';
    issues.forEach(i=>{const d=document.createElement('div');d.className=`issue urgency-${i.urgency}`;d.innerHTML=`<div><strong>${i.issue_id}</strong> · Room ${i.room_id} · ${escapeHtml(i.issue_type || 'General')} · ${i.urgency} · ${i.description} · <em>${i.status}</em>${i.assigned_to?' → '+i.assigned_to:''}${i.assigned_specialty?' ('+i.assigned_specialty+')':''}</div>`;issuesList.appendChild(d);});
    // Issues page (filtered)
    renderIssuesPage(issues);

    renderGuestManagement(state);

    // History
    renderHistory('checkin-history', checkinHistory);
    renderHistory('checkout-history', checkoutHistory);
    renderFrontDeskRequests(state);
    renderLostFound(state);

    populateSelects(state);
    renderHousekeepingQueue(state);
    renderHousekeepingArchive();
    renderHousekeepingToolArchives();
    renderCleaningArchive(state);
    renderMaintenanceArchive();
    renderGuestStayStatus();
    refreshUiIcons();
}

function buildGuestManagementRows(state) {
    const rows = guestManagementRows.length ? [...guestManagementRows] : [];
    const byKey = new Map(rows.map(row => [String(row.guest_id || `${row.status}-${row.room_id}-${row.name}`), row]));
    const allRooms = Object.values(state.rooms || {});
    Object.entries(state.guests || {}).forEach(([rid, name]) => {
        const room = allRooms.find(r => String(r.room_id) === String(rid)) || {};
        const details = (state.guest_details || {})[String(rid)] || {};
        const key = String(details.guest_id || `active-${rid}`);
        byKey.set(key, {
            ...(byKey.get(key) || {}),
            guest_id: key,
            name: details.name || name || 'Guest',
            phone: details.phone || '',
            email: details.email || '',
            room_id: String(rid),
            room_type: room.room_type || '',
            floor: room.floor || '',
            rate: room.rate || '',
            nights: details.nights || '',
            stay_count: details.stay_count || 0,
            is_vip: Boolean(details.is_vip),
            status: 'Checked-In',
            orders: [
                ...Object.values(state.orders || {}).filter(o => String(o.room_id) === String(rid)),
                ...((state.order_history || {})[String(rid)] || []),
            ],
        });
    });
    return Array.from(byKey.values());
}

function renderGuestManagement(state) {
    const list = document.getElementById('guests-list');
    if (!list) return;
    const count = document.getElementById('guests-count');
    const status = document.getElementById('guest-search-status');
    const q = normalizeSearchText(guestSearchQuery);
    const rows = buildGuestManagementRows(state);
    const normalizedFilter = guestStatusFilter === 'checked-in' ? 'Checked-In'
        : guestStatusFilter === 'checked-out' ? 'Checked-Out' : '';
    const visibleRows = rows.filter(row => {
        if (normalizedFilter && row.status !== normalizedFilter) return false;
        if (!q) return true;
        return normalizeSearchText([
            row.name, row.room_id, `room ${row.room_id}`, row.phone, row.email,
            row.room_type, row.status, row.floor ? `floor ${row.floor}` : '',
        ].filter(Boolean).join(' ')).includes(q);
    }).sort((a, b) => {
        if (a.status !== b.status) return a.status === 'Checked-In' ? -1 : 1;
        return String(a.name || '').localeCompare(String(b.name || ''));
    });
    if (count) count.textContent = rows.length;
    if (status) {
        if (!guestManagementLoaded && !rows.length) status.textContent = 'Loading guest directory...';
        else if (q || normalizedFilter) status.textContent = `${visibleRows.length} result${visibleRows.length === 1 ? '' : 's'} from ${rows.length} guest record${rows.length === 1 ? '' : 's'}`;
        else status.textContent = `${rows.length} guest record${rows.length === 1 ? '' : 's'} available`;
    }
    list.innerHTML = visibleRows.length ? '' : '<div class="empty-state">No guest record matches this view</div>';
    visibleRows.forEach(row => {
        const isActive = row.status === 'Checked-In';
        const orders = row.orders || [];
        const card = document.createElement('button');
        card.type = 'button';
        card.className = `admin-guest-card ${isActive ? '' : 'checked-out'}`;
        card.onclick = () => openGuestManagementDetail(row);
        const initials = String(row.name || 'G').trim().slice(0, 1).toUpperCase() || 'G';
        const vip = row.is_vip ? ' · VIP' : '';
        card.innerHTML = `<span class="admin-guest-avatar">${escapeHtml(initials)}</span>
            <span class="admin-guest-main"><strong>${escapeHtml(row.name || 'Guest')}</strong><small>${escapeHtml(row.phone || row.email || 'No contact saved')}</small></span>
            <span class="admin-guest-meta"><strong>Room ${escapeHtml(row.room_id || '—')}</strong><small>${escapeHtml(row.room_type || 'Room')} · Floor ${escapeHtml(row.floor || '—')}</small></span>
            <span class="admin-guest-meta"><strong>${escapeHtml(row.nights || '—')} nights</strong><small>${escapeHtml(String(row.stay_count || 0))} stays${vip}</small></span>
            <span class="admin-guest-pill ${isActive ? '' : 'muted'}">${escapeHtml(row.status || 'Record')}</span>
            ${orders.length ? `<span class="admin-guest-pill muted">${orders.length} orders</span>` : ''}`;
        list.appendChild(card);
    });
}

function openGuestManagementDetail(row) {
    const orders = row.orders || [];
    const bill = row.bill || {};
    const isActive = row.status === 'Checked-In';
    const statusClass = isActive ? 'active' : 'closed';
    const roomType = row.room_type || bill.room_type || 'Room';
    const floor = row.floor || bill.floor || '';
    const nights = row.nights || bill.nights || '';
    const contact = row.phone || row.email || 'No contact saved';
    const ordersHtml = orders.length
        ? `<div class="guest-profile-section"><h4>Service / Order History</h4><div class="guest-order-stack">${orders.map(order => {
            const items = (order.items || []).map(item => `${item.qty || 1}× ${item.name}`).join(', ');
            return `<div class="guest-detail-order"><strong>${escapeHtml(order.order_id || 'Order')}</strong><span>${escapeHtml(order.state || '')}</span><small>${escapeHtml(items || order.items || 'No item detail')}</small></div>`;
        }).join('')}</div></div>`
        : '<div class="guest-profile-section muted-detail">No service orders recorded for this guest.</div>';
    const billHtml = bill.total !== undefined
        ? `<div class="guest-profile-section"><h4>Final Bill</h4><div class="guest-bill-grid"><div><span>Total</span><strong>$${escapeHtml(bill.total)}</strong></div><div><span>Room charges</span><strong>$${escapeHtml(bill.room_total || 0)}</strong></div><div><span>Services</span><strong>$${escapeHtml(bill.room_service_total || 0)}</strong></div><div><span>Late checkout</span><strong>$${escapeHtml(bill.late_checkout_fee || 0)}</strong></div></div></div>`
        : '';
    showModal('user-round', 'Guest Details', `<div class="guest-profile">
        <div class="guest-profile-hero">
            <span class="guest-profile-avatar">${escapeHtml(String(row.name || 'G').slice(0, 1).toUpperCase())}</span>
            <div>
                <h3>${escapeHtml(row.name || 'Guest')}</h3>
                <p>Room ${escapeHtml(row.room_id || '—')} ${floor ? '· Floor ' + escapeHtml(floor) : ''}</p>
            </div>
            <span class="guest-profile-status ${statusClass}">${escapeHtml(row.status || 'Record')}</span>
        </div>
        <div class="guest-profile-grid">
            <div><span>Room Type</span><strong>${escapeHtml(roomType)}</strong></div>
            <div><span>Rate</span><strong>${row.rate || bill.room_rate ? `$${escapeHtml(row.rate || bill.room_rate)}/night` : '—'}</strong></div>
            <div><span>Nights</span><strong>${escapeHtml(nights || '—')}</strong></div>
            <div><span>Contact</span><strong>${escapeHtml(contact)}</strong></div>
            <div><span>Completed Stays</span><strong>${escapeHtml(String(row.stay_count || 0))}</strong></div>
            <div><span>VIP</span><strong>${row.is_vip ? 'Yes' : 'No'}</strong></div>
        </div>
        ${ordersHtml}
        ${billHtml}
    </div>`);
}

function isFrontDeskOrder(order) {
    return orderHasItem(order, 'checkout_request') || orderHasItem(order, 'extend_stay_request');
}

function frontDeskOrderTitle(order) {
    if (orderHasItem(order, 'extend_stay_request')) return `Stay extension · +${extractExtendNights(order)} night${extractExtendNights(order) === 1 ? '' : 's'}`;
    if (orderHasItem(order, 'checkout_request')) return 'Checkout request';
    return 'Front desk request';
}

function frontDeskOrderDetail(order) {
    if (orderHasItem(order, 'extend_stay_request')) {
        const nights = extractExtendNights(order);
        return `Guest asks to add ${nights} night${nights === 1 ? '' : 's'}. Reception approves it, then the extra nights are added to the final checkout bill.`;
    }
    if (orderHasItem(order, 'checkout_request')) {
        return 'Guest notified the front desk that they are leaving. Reception still completes the official checkout and final bill.';
    }
    return 'Front desk follow-up required.';
}

function renderFrontDeskRequests(state) {
    const targets = [
        { list: document.getElementById('frontdesk-request-list'), count: document.getElementById('frontdesk-request-count') },
    ].filter(target => target.list);
    if (!targets.length) return;
    const requests = Object.values(state.orders || {})
        .filter(isFrontDeskOrder)
        .filter(order => order.state !== 'Delivered')
        .sort((a, b) => new Date(a.created_at || 0) - new Date(b.created_at || 0));
    targets.forEach(({ list, count }) => {
        if (count) count.textContent = requests.length;
        list.innerHTML = requests.length ? '' : '<div class="empty-state">No front desk requests</div>';
        requests.forEach(order => {
            const isExtend = orderHasItem(order, 'extend_stay_request');
            const action = isExtend
                ? `<div class="frontdesk-actions">
                    <button type="button" class="btn btn-success queue-action-btn" onclick="approveStayExtension('${escapeHtml(order.order_id)}')">Approve</button>
                    <button type="button" class="btn btn-secondary queue-action-btn" onclick="openCancelFrontDeskRequest('${escapeHtml(order.order_id)}')">Cancel</button>
                </div>`
                : `<button type="button" class="btn btn-primary btn-full queue-action-btn" onclick="selectCheckoutFromFrontDesk('${escapeHtml(String(order.room_id))}')">Prepare Checkout</button>`;
            const d = document.createElement('div');
            d.className = 'service-card frontdesk-card';
            d.innerHTML = `<div class="service-card-top">
                <strong>${escapeHtml(order.order_id)}</strong>
                <span class="status-pill order-status">${escapeHtml(order.state)}</span>
            </div>
            <div class="service-card-meta">Room ${escapeHtml(order.room_id)} · ${escapeHtml(frontDeskOrderTitle(order))}</div>
            <div class="service-card-detail">${escapeHtml(frontDeskOrderDetail(order))}</div>
            ${action}`;
            list.appendChild(d);
        });
    });
}

function renderLostFound(state) {
    const list = document.getElementById('lost-found-list');
    const count = document.getElementById('lost-found-count');
    if (!list) return;
    const items = Object.values(state.lost_found || {})
        .sort((a, b) => String(b.item_id || '').localeCompare(String(a.item_id || '')));
    if (count) count.textContent = items.length;
    list.innerHTML = items.length ? '' : '<div class="empty-state">No lost items reported</div>';
    items.forEach(item => {
        const closed = item.status === 'Returned / Closed';
        const contact = item.guest_contact || {};
        const contactBits = [contact.name, contact.phone, contact.email].filter(Boolean);
        const contactHtml = contactBits.length
            ? `<div class="lost-found-contact"><strong>Last guest contact</strong><span>${contactBits.map(escapeHtml).join(' · ')}</span></div>`
            : '<div class="lost-found-contact muted"><strong>Follow-up</strong><span>Reception logs this item and waits for the guest to call or identify it.</span></div>';
        const card = document.createElement('div');
        card.className = `lost-found-card ${closed ? 'closed' : ''}`;
        card.innerHTML = `<div class="service-card-top">
            <strong>${escapeHtml(item.item_id)}</strong>
            <span class="status-pill">${escapeHtml(item.status || 'Reported')}</span>
        </div>
        <div class="service-card-meta">${item.room_id ? `Room ${escapeHtml(item.room_id)}` : 'Public area'} · ${escapeHtml(item.location_label || item.location || 'Hotel area')}${item.location_detail ? ' · ' + escapeHtml(item.location_detail) : ''}</div>
        <p>${escapeHtml(item.description || 'Item found')}</p>
        ${contactHtml}
        ${renderPhotoPreview(item.photo, 'Found item photo')}
        ${currentUser.role === 'reception' && !closed ? `<button type="button" class="btn btn-success btn-full queue-action-btn" onclick="resolveLostFound('${escapeHtml(item.item_id)}')">Mark Returned / Closed</button>` : ''}`;
        list.appendChild(card);
    });
}

async function resolveLostFound(itemId) {
    const res = await apiPost('/api/lost-found/resolve', { item_id: itemId });
    if (!res) return;
    if (!lastState.lost_found) lastState.lost_found = {};
    lastState.lost_found[res.item_id] = res;
    render(lastState);
    showModal('luggage', 'Lost Item Closed', `<p>${escapeHtml(res.item_id)} is marked returned / closed.</p>`);
}

async function renderHousekeepingArchive() {
    const list = document.getElementById('hk-history-list');
    if (!list || currentUser.role !== 'housekeeping') return;
    try {
        const r = await fetch('/api/housekeeping/history', { headers: authHeaders() });
        const history = r.ok ? await r.json() : [];
        const completed = history.filter(t => String(t.status || '').toLowerCase().includes('clean'));
        list.innerHTML = completed.length ? '' : '<div class="empty-state">No completed housekeeping work yet</div>';
        if (completed.length) {
            const summary = document.createElement('div');
            summary.className = 'archive-summary';
            summary.innerHTML = `<strong>${completed.length}</strong><span>room cleaning task${completed.length === 1 ? '' : 's'} completed</span>`;
            list.appendChild(summary);
        }
        completed.slice(-20).reverse().forEach(task => {
            const row = document.createElement('div');
            row.className = 'history-item';
            row.innerHTML = `<div><strong>${escapeHtml(task.task_id || 'Task')}</strong> · Room ${escapeHtml(task.room_id || '')}
                <div style="font-size:12px;color:var(--text-secondary);margin-top:4px">${escapeHtml(task.status || 'Clean')} ${task.assigned_staff ? '· ' + escapeHtml(task.assigned_staff) : ''}</div>
            </div>`;
            list.appendChild(row);
        });
    } catch (_) {
        list.innerHTML = '<div class="empty-state">Could not load archive</div>';
    }
}

function renderCleaningArchive(state) {
    const list = document.getElementById('cleaning-history-list');
    if (!list) return;
    const source = [
        ...(state.cleaning_history || []),
        ...cleaningArchive,
    ];
    const seen = new Set();
    const history = source
        .filter(req => ['Completed', 'Clean', 'Done', 'Delivered'].includes(String(req.state || req.status || '')))
        .filter(req => {
            const key = req.request_id || `${req.room_id}-${req.completed_at || req.updated_at || req.created_at || ''}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        })
        .slice(-40).reverse();
    list.innerHTML = history.length ? '' : '<div class="empty-state">No completed guest cleaning yet</div>';
    if (history.length) {
        const summary = document.createElement('div');
        summary.className = 'archive-summary';
        summary.innerHTML = `<strong>${history.length}</strong><span>completed in-room cleaning request${history.length === 1 ? '' : 's'}</span>`;
        list.appendChild(summary);
    }
    history.forEach(req => {
        const meta = CLEANING_TYPE_META[req.cleaning_type] || { title: 'Room Cleaning' };
        const row = document.createElement('div');
        row.className = 'history-item';
        row.innerHTML = `<div><strong>${escapeHtml(req.request_id || 'Cleaning')}</strong> · Room ${escapeHtml(req.room_id || '')} · ${escapeHtml(meta.title)}
            <div style="font-size:12px;color:var(--text-secondary);margin-top:4px">${escapeHtml(cleaningDisplayState(req.state || 'Completed'))}${req.completed_at ? ' · ' + escapeHtml(formatCheckoutTime(req.completed_at)) : ''}</div>
        </div>${req.after_photo ? renderPhotoPreview(req.after_photo, 'After cleaning photo') : ''}`;
        list.appendChild(row);
    });
}

function saveCleaningArchive() {
    localStorage.setItem('hotelOS_cleaning_archive', JSON.stringify(cleaningArchive.slice(-100)));
}

function rememberCleaningArchive(req) {
    if (!req) return;
    const normalized = {
        ...req,
        state: req.state || req.status || 'Completed',
        completed_at: req.completed_at || req.updated_at || new Date().toISOString(),
    };
    const key = normalized.request_id || `${normalized.room_id}-${normalized.completed_at}`;
    cleaningArchive = cleaningArchive.filter(item => (item.request_id || `${item.room_id}-${item.completed_at}`) !== key);
    cleaningArchive.push(normalized);
    cleaningArchive = cleaningArchive.slice(-100);
    saveCleaningArchive();
}

function saveHousekeepingToolArchives() {
    localStorage.setItem('hotelOS_hk_restock_archive', JSON.stringify(hkRestockArchive.slice(-100)));
    localStorage.setItem('hotelOS_hk_lost_archive', JSON.stringify(hkLostArchive.slice(-100)));
}

function renderArchiveRows(list, rows, emptyText, formatter) {
    if (!list) return;
    list.innerHTML = rows.length ? '' : `<div class="empty-state">${escapeHtml(emptyText)}</div>`;
    rows.slice(-40).reverse().forEach(row => {
        const item = document.createElement('div');
        item.className = 'history-item hk-archive-item';
        item.innerHTML = formatter(row);
        list.appendChild(item);
    });
}

function renderHousekeepingToolArchives() {
    renderArchiveRows(
        document.getElementById('hk-restock-history-list'),
        hkRestockArchive,
        'No supply restock requests yet',
        row => `<div><strong>${escapeHtml(row.order_id || 'Supply request')}</strong> · Room ${escapeHtml(row.room_id || '')}
            <div class="archive-subline">${escapeHtml(row.qty || 1)} total · ${escapeHtml(row.item || 'Supply')} ${row.notes ? '· ' + escapeHtml(row.notes) : ''}</div>
        </div><span class="status-pill">${escapeHtml(row.status || 'Sent')}</span>`
    );
    renderArchiveRows(
        document.getElementById('hk-lost-found-history-list'),
        hkLostArchive,
        'No lost item reports yet',
        row => `<div><strong>${escapeHtml(row.item_id || 'Lost item')}</strong> · ${row.room_id ? 'Room ' + escapeHtml(row.room_id) : escapeHtml(row.location_label || row.location || 'Hotel area')}
            <div class="archive-subline">${escapeHtml(row.description || 'Item found in room')}</div>
        </div><span class="status-pill">${escapeHtml(row.status || 'Reported')}</span>`
    );
}

function renderMaintenanceArchive() {
    const lists = ['maintenance-history-list', 'maintenance-history-list-main']
        .map(id => document.getElementById(id))
        .filter(Boolean);
    if (!lists.length) return;
    const resolved = (lastState?.maintenance_history || []).slice(-20).reverse();
    lists.forEach(list => {
        list.innerHTML = resolved.length ? '' : '<div class="empty-state">No resolved maintenance work yet</div>';
        resolved.forEach(issue => {
            const row = document.createElement('div');
            row.className = `history-item urgency-${issue.urgency || 'Normal'}`;
            row.innerHTML = `<div><strong>${escapeHtml(issue.issue_id || 'Issue')}</strong> · Room ${escapeHtml(issue.room_id || '')} · ${escapeHtml(issue.issue_type || 'General')}
                <div style="font-size:12px;color:var(--text-secondary);margin-top:4px">Resolved ${issue.assigned_to ? 'by ' + escapeHtml(issue.assigned_to) : ''}</div>
            </div>`;
            list.appendChild(row);
        });
    });
}

function selectCheckoutFromFrontDesk(roomId) {
    const search = document.getElementById('checkout-room-search');
    if (search) search.value = `Room ${roomId}`;
    const option = checkoutRoomOptions.find(o => String(o.roomId) === String(roomId));
    if (option) {
        setSelectedCheckoutGuest(option);
        document.getElementById('checkout-search-results')?.classList.add('hidden');
    } else {
        renderCheckoutRoomOptions();
    }
    showToast(`Room ${roomId} selected for checkout`);
}

function openCancelFrontDeskRequest(orderId) {
    const order = lastState?.orders?.[orderId];
    if (!order) return showToast('Request not found', true);
    showModal('triangle-alert', 'Cancel Extension Request', `<p>Write the reason Reception is rejecting this stay extension.</p>
        <div class="detail-row"><span>Request</span><strong>${escapeHtml(orderId)}</strong></div>
        <div class="detail-row"><span>Room</span><strong>${escapeHtml(order.room_id)}</strong></div>
        <div class="form-group" style="margin-top:14px">
            <label>Cancellation reason</label>
            <textarea id="frontdesk-cancel-reason" rows="4" placeholder="e.g. Room is already booked for another guest" style="width:100%;padding:12px;border:1.5px solid var(--border);border-radius:8px;font-family:inherit"></textarea>
        </div>
        <div class="modal-actions">
            <button type="button" class="btn btn-danger" onclick="cancelFrontDeskRequest('${escapeHtml(orderId)}')">Cancel Request</button>
            <button type="button" class="btn btn-secondary" onclick="hideModal()">Keep Request</button>
        </div>`);
    document.getElementById('modal-ok').style.display = 'none';
}

async function cancelFrontDeskRequest(orderId) {
    const reason = (document.getElementById('frontdesk-cancel-reason')?.value || '').trim();
    if (!reason) return showToast('Write a cancellation reason', true);
    const res = await apiPost('/api/frontdesk-request/cancel', { order_id: orderId, reason });
    if (!res) return;
    if (lastState?.orders) delete lastState.orders[orderId];
    hideModal();
    if (lastState) render(lastState);
    showModal('circle-check', 'Request Cancelled', `<p><strong>${escapeHtml(orderId)}</strong> was cancelled.</p>
        <div class="detail-row"><span>Reason</span><strong>${escapeHtml(reason)}</strong></div>`);
}

async function completeFrontDeskOrder(orderId) {
    let res = null;
    for (let i = 0; i < 2; i += 1) {
        res = await apiPost('/api/advance', {
            order_id: orderId,
            actor: currentUser.role_label || currentUser.display_name || 'Reception',
            actor_role: currentUser.role,
        }, true);
        if (!res || res.state === 'Delivered') break;
    }
    if (res && lastState?.orders && res.state === 'Delivered') delete lastState.orders[res.order_id];
    return res;
}

async function approveStayExtension(orderId) {
    const order = lastState?.orders?.[orderId];
    if (!order) return showToast('Request not found', true);
    const additionalNights = extractExtendNights(order);
    const res = await apiPost('/api/extend-stay', {
        room_id: parseInt(order.room_id, 10),
        additional_nights: additionalNights,
    });
    if (!res) return;
    if (lastState) {
        if (!lastState.guest_details) lastState.guest_details = {};
        const rid = String(res.room_id);
        lastState.guest_details[rid] = {
            ...(lastState.guest_details[rid] || {}),
            guest_id: res.guest_id,
            name: res.name,
            nights: res.nights,
            is_vip: res.is_vip,
            stay_count: res.stay_count,
        };
        if (!lastState.guests) lastState.guests = {};
        lastState.guests[rid] = res.name;
    }
    await completeFrontDeskOrder(orderId);
    if (lastState) render(lastState);
    showModal('circle-check', 'Stay Extension Approved', `<div class="extension-success">
        <div class="extension-success-hero">
            <span class="extension-success-label">Room</span>
            <strong>${escapeHtml(res.room_id)}</strong>
            <span class="extension-success-badge">Approved</span>
        </div>
        <div class="extension-success-grid">
            <div><span>Added nights</span><strong>+${escapeHtml(additionalNights)}</strong></div>
            <div><span>Total stay</span><strong>${escapeHtml(res.nights)} nights</strong></div>
        </div>
        <div class="extension-success-note">
            Checkout billing will automatically use this updated nights total.
        </div>
    </div>`);
}

function renderIssuesPage(issues) {
    const el=document.getElementById('issues-list-page'); if(!el) return;
    const filtered = currentIssueFilter==='all' ? issues : issues.filter(i=>i.urgency===currentIssueFilter);
    el.innerHTML = filtered.length===0?'<div class="empty-state">No issues</div>':'';
    filtered.forEach(i=>{const d=document.createElement('div');d.className=`issue urgency-${i.urgency}`;d.innerHTML=`<div><strong>${i.issue_id}</strong> · Room ${i.room_id} · ${escapeHtml(i.issue_type || 'General')} · <strong>${i.urgency}</strong> · ${i.description} · <em>${i.status}</em>${i.assigned_to?' → '+i.assigned_to:''}${i.assigned_specialty?' ('+i.assigned_specialty+')':''}</div>`;el.appendChild(d);});
}

function filterIssues(level) {
    currentIssueFilter=level;
    document.querySelectorAll('.filter-btn').forEach(b=>b.classList.remove('active'));
    event.target.classList.add('active');
    if(lastState) render(lastState);
}

function renderHistory(id, list) {
    const el=document.getElementById(id); if(!el) return;
    el.innerHTML = list.length===0?'<div class="empty-state">No records yet</div>':'';
    list.slice().reverse().forEach(item=>{
        const d=document.createElement('div');d.className='history-item';d.style.cursor='pointer';
        d.innerHTML=`<div><strong>${item.name}</strong> — Room ${item.room} ${item.extra||''}</div><div class="time">${item.time}</div>`;
        d.onclick=()=>{
            if(item.bill){
                showModal('receipt-text','Bill Details', formatBillDetailHtml(item.bill, item.name, item.room));
            } else {
                const rm = lastState.rooms ? lastState.rooms[item.room] : null;
                showModal('user-round','Check-In Details',`<div class="detail-row"><span>Guest</span><strong>${item.name}</strong></div><div class="detail-row"><span>Room</span><strong>${item.room}</strong></div><div class="detail-row"><span>Room Type</span><strong>${rm?rm.room_type:'-'}</strong></div><div class="detail-row"><span>Floor</span><strong>${rm?rm.floor:'-'}</strong></div><div class="detail-row"><span>Rate</span><strong>${rm?'$'+rm.rate+'/night':'-'}</strong></div><div class="detail-row"><span>Near Elevator</span><strong>${rm?(rm.near_elevator?'Yes':'No'):'-'}</strong></div><div class="detail-row"><span>Check-In Time</span><strong>${item.time}</strong></div>`);
            }
        };
        el.appendChild(d);
    });
}

function capacityLabel(room) {
    const capacity = room.capacity || (room.room_type === 'suite' ? 4 : room.room_type === 'single' ? 1 : 2);
    return `${capacity} guest${capacity === 1 ? '' : 's'}`;
}

function renderFloor(container, rooms, state) {
    container.innerHTML='';
    rooms.forEach(r=>{
        const gName = state.guests && state.guests[String(r.room_id)];
        const gDet = state.guest_details && state.guest_details[String(r.room_id)];
        const effectiveStatus = gName && r.status === 'Ready' ? 'Occupied' : (r.status || 'Ready');
        const cls=(effectiveStatus||'').replace(/\s+/g,'');
        const roomIcon = effectiveStatus === 'Occupied' ? 'user-round' :
            effectiveStatus === 'Dirty' ? 'spray-can' :
            effectiveStatus === 'Cleaning In Progress' ? 'sparkles' :
            effectiveStatus === 'Maintenance' ? 'wrench' :
            r.room_type === 'suite' ? 'sofa' :
            r.room_type === 'accessible' ? 'accessibility' : 'bed';
        const guest = gName ? `<div class="room-guest"><span>Guest</span><strong>${escapeHtml(gName)}</strong></div>` : '';
        const rate = r.rate ? `$${r.rate}/night` : '';
        const floorLabel = r.floor ? `Floor ${r.floor}` : '';
        const div=document.createElement('div');
        div.className='room '+cls;
        div.style.cursor='pointer';
        div.innerHTML=`<div class="room-card-top">
            <span class="room-type-chip">${escapeHtml(r.room_type)}</span>
            <span class="room-icon">${iconHtml(roomIcon)}</span>
        </div>
        <div class="room-mainline">
            <div class="num">${escapeHtml(r.room_id)}</div>
            <div class="room-rate">${escapeHtml(rate)}</div>
        </div>
        <div class="room-meta"><span>${escapeHtml(floorLabel)}</span><span>${capacityLabel(r)}</span></div>
        <div class="room-footer">
            <div class="status">${escapeHtml(r.status)}</div>
            ${guest}
        </div>`;
        div.querySelector('.status').textContent = effectiveStatus;
        div.onclick=function(){
            var capacity = r.capacity || (r.room_type==='suite'?4:r.room_type==='single'?1:2);
            var amenities=r.room_type==='suite'?'WiFi, TV, Mini-bar, Safe, Bathrobe, Coffee Machine, Living Room, Jacuzzi':r.room_type==='accessible'?'WiFi, TV, Wheelchair Access, Grab Bars, Low Bed':'WiFi, TV, Mini-bar, Safe';
            var cleanedAt = r.cleaned_at ? new Date(r.cleaned_at) : null;
            var now = new Date();
            var cleanInfo = '';
            if (cleanedAt) {
                var diffMs = now - cleanedAt;
                var diffDays = Math.floor(diffMs / (1000*60*60*24));
                var diffHours = Math.floor(diffMs / (1000*60*60));
                if (diffDays > 0) cleanInfo = diffDays + ' days ago';
                else if (diffHours > 0) cleanInfo = diffHours + ' hours ago';
                else cleanInfo = 'Just now';
            }
            var isClean = effectiveStatus === 'Ready';
            var statusColor = effectiveStatus==='Ready'?'#22c55e':effectiveStatus==='Occupied'?'#4f6ef7':effectiveStatus==='Dirty'?'#f59e0b':'#eab308';
            var statusLabel = effectiveStatus==='Ready'?'Available':effectiveStatus;
            var cleanSpan = cleanInfo ? '<span style="font-size:12px;color:#888;margin-left:8px">\u23F0 '+cleanInfo+'</span>' : '';
            var amenitiesHtml = amenities.split(', ').map(function(a, idx){
                var icon = '';
                if(a==='WiFi') icon='\u{1F4F6} ';
                else if(a==='TV') icon='\u{1F4FA} ';
                else if(a==='Mini-bar') icon='\u2714 ';
                else if(a==='Safe') icon='\u{1F512} ';
                else if(a==='Bathrobe') icon='\u2714 ';
                else if(a==='Coffee Machine') icon='\u2714 ';
                else if(a==='Living Room') icon='\u2714 ';
                else if(a==='Jacuzzi') icon='\u2714 ';
                else icon='\u2714 ';
                return '<span class="amenity-tag" style="animation-delay:'+(idx*0.08)+'s">'+icon+a+'</span>';
            }).join('');
            var buttons = '';
            if(effectiveStatus==='Ready' && currentUser.role === 'reception'){
                buttons = '<div style="margin-top:20px;display:flex;gap:10px">'
                    + '<button onclick="startCheckinFromRoom('+r.room_id+')" style="flex:1;padding:14px;background:#4f6ef7;color:white;border:none;border-radius:10px;cursor:pointer;font-weight:600;font-size:14px">\u27A1 Check-in</button>'
                    + '<button onclick="hideModal()" style="flex:1;padding:14px;background:#f3f4f6;color:#374151;border:1.5px solid #e5e7eb;border-radius:10px;cursor:pointer;font-weight:600;font-size:14px">\u2715 Close</button>'
                    + '</div>';
            } else {
                buttons = '<div style="margin-top:20px"><button onclick="hideModal()" style="width:100%;padding:14px;background:#f3f4f6;color:#374151;border:1.5px solid #e5e7eb;border-radius:10px;cursor:pointer;font-weight:600;font-size:14px">\u2715 Close</button></div>';
            }
            var html = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">'
                + '<span style="font-size:40px;font-weight:800;color:#4f6ef7">'+r.room_id+'</span>'
                + '<span style="background:#eef2ff;color:#4f6ef7;padding:6px 16px;border-radius:20px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.5px">'+r.room_type+'</span>'
                + '</div>'
                + '<hr style="border:none;border-top:1.5px solid #f0f0f0;margin-bottom:20px">'
                + '<div class="room-info-grid" style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:20px;animation-delay:0.1s">'
                + '<div style="background:#f8fafc;border:1.5px solid #e5e7eb;border-radius:12px;padding:16px;text-align:center"><div style="font-size:10px;color:#9ca3af;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px;font-weight:600">FLOOR</div><div style="font-size:20px;font-weight:700;color:#1f2937">Floor '+r.floor+'</div></div>'
                + '<div style="background:#f8fafc;border:1.5px solid #e5e7eb;border-radius:12px;padding:16px;text-align:center"><div style="font-size:10px;color:#9ca3af;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px;font-weight:600">CAPACITY</div><div style="font-size:20px;font-weight:700;color:#1f2937">'+capacity+' guests</div></div>'
                + '<div style="background:#f8fafc;border:1.5px solid #e5e7eb;border-radius:12px;padding:16px;text-align:center"><div style="font-size:10px;color:#9ca3af;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px;font-weight:600">RATE</div><div style="font-size:20px;font-weight:700;color:#1f2937">$'+r.rate+'/night</div></div>'
                + '<div style="background:#f8fafc;border:1.5px solid #e5e7eb;border-radius:12px;padding:16px;text-align:center"><div style="font-size:10px;color:#9ca3af;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px;font-weight:600">STATUS</div><div style="font-size:18px;font-weight:700;color:'+statusColor+'">'+statusLabel+'</div></div>'
                + '</div>'
                + '<div style="margin-bottom:20px"><div style="font-weight:600;margin-bottom:10px;font-size:14px">\u{1F9F9} Cleanliness</div>'
                + '<div style="background:#f8fafc;border:1.5px solid #e5e7eb;border-radius:12px;padding:14px;display:flex;align-items:center;gap:10px">'
                + '<span style="color:'+(isClean?'#22c55e':'#f59e0b')+';font-weight:600;font-size:14px">'+(isClean?'\u2705 Clean':'\u26A0\uFE0F Not Cleaned')+'</span>'
                + cleanSpan
                + '</div></div>'
                + '<div><div style="font-weight:600;margin-bottom:10px;font-size:14px">\u{1F3E8} Amenities</div>'
                + '<div style="display:flex;flex-wrap:wrap;gap:8px">'+amenitiesHtml+'</div></div>'
                + buttons;
            document.getElementById('modal-ok').style.display='none';
            showModal('\u{1F3E8}','Room Details', html);
        };
        container.appendChild(div);
    });
}

function populateSelects(state) {
    const rooms=Object.values(state.rooms||{}).sort((a,b)=>a.room_id-b.room_id);
    const occupied=rooms.filter(r=>r.status==='Occupied'), dirty=rooms.filter(r=>r.status==='Dirty'), beingCleaned=rooms.filter(r=>r.status==='Cleaning In Progress');
    checkoutRoomOptions = buildCheckoutRoomOptions(state, rooms);
    renderCheckoutRoomOptions();
    let orderRooms = occupied;
    if (currentUser.role === 'guest' && currentUser.room_id) {
        orderRooms = occupied.filter(r => String(r.room_id) === String(currentUser.room_id));
    }
    orderRoomOptions = orderRooms.map(r => ({
        value: r.room_id,
        roomId: String(r.room_id),
        guestName: state.guests[String(r.room_id)] || 'Guest',
        label: `Room ${r.room_id} — ${state.guests[String(r.room_id)]||'Guest'}`,
    }));
    setOpts('order-room-select', orderRoomOptions);
    renderOrderRoomOptions();
    cleaningRoomOptions = occupied.map(r => ({
        value: r.room_id,
        roomId: String(r.room_id),
        guestName: state.guests[String(r.room_id)] || 'Guest',
        label: `Room ${r.room_id} — ${state.guests[String(r.room_id)]||'Guest'}`,
    }));
    setOpts('cleaning-service-room-select', cleaningRoomOptions);
    renderCleaningRoomOptions();
    const housekeepingRoomOptions = rooms
        .filter(r => r.status === 'Dirty' || r.status === 'Cleaning In Progress' || r.status === 'Ready')
        .map(r => ({ value: r.room_id, label: `Room ${r.room_id} — ${r.status}` }));
    setOpts('hk-restock-room', housekeepingRoomOptions);
    setOpts('lost-found-room', [
        { value: '', label: 'No room / public area' },
        ...rooms.map(r => ({ value: r.room_id, label: `Room ${r.room_id} — ${r.status}` })),
    ]);
    setOpts('report-room-select',rooms.map(r=>({value:r.room_id,label:`Room ${r.room_id} — ${r.room_type}`})));
    setOpts('cleaning-advance-select', Object.values(state.cleaning_requests || {}).map(c => {
        const meta = CLEANING_TYPE_META[c.cleaning_type] || { title: 'Cleaning' };
        return { value: c.request_id, label: `${c.request_id} · Room ${c.room_id} · ${meta.title} · ${c.state}` };
    }));
    updateCleaningAdvancePhotoLabel();
    setOpts('resolve-issue-select',Object.values(state.issues||{}).filter(i=>i.assigned_to).map(i=>({value:i.issue_id,label:`${i.issue_id} — Room ${i.room_id} (${i.urgency}) → ${i.assigned_to}`})));
}

function setOpts(id,opts){const sel=document.getElementById(id);if(!sel)return;const prev=sel.value;sel.innerHTML='';sel.disabled=false;if(opts.length===0){const o=document.createElement('option');o.value='';o.textContent='— None available —';o.disabled=true;o.selected=true;sel.appendChild(o);sel.disabled=true;return;}opts.forEach(o=>{const op=document.createElement('option');op.value=o.value;op.textContent=o.label;sel.appendChild(op);});if(opts.find(o=>String(o.value)===prev))sel.value=prev;}
function getSelectedCleaningRequest() {
    const select = document.getElementById('cleaning-advance-select');
    const id = select && select.value;
    return id && lastState && lastState.cleaning_requests ? lastState.cleaning_requests[id] : null;
}
function updateCleaningAdvancePhotoLabel() {
    const label = document.getElementById('cleaning-advance-photo-label');
    if (!label) return;
    const req = getSelectedCleaningRequest();
    label.textContent = req && req.state === 'In Progress'
        ? 'After Cleaning Photo (required)'
        : 'Before Cleaning Photo (required)';
}
function isActiveGuestDetails(details) {
    if (!details) return true;
    return details.status !== 'Checked-Out' && !details.checked_out_at;
}
function guestNameForRoom(state, roomId) {
    const rid = String(roomId);
    const details = (state.guest_details || {})[rid] || {};
    return (state.guests || {})[rid] || details.name || 'Guest';
}
function buildCheckoutRoomOptions(state, rooms) {
    const roomById = new Map(rooms.map(room => [String(room.room_id), room]));
    const optionsByRoom = new Map();
    function addOption(roomId, guestName) {
        const rid = String(roomId || '').trim();
        if (!rid) return;
        const details = (state.guest_details || {})[rid] || {};
        if (!isActiveGuestDetails(details)) return;
        const room = roomById.get(rid) || {};
        const name = guestName || details.name || (state.guests || {})[rid] || 'Guest';
        optionsByRoom.set(rid, {
            value: room.room_id || rid,
            roomId: rid,
            guestName: name,
            label: `Room ${rid} — ${name}`,
        });
    }
    rooms
        .filter(room => room.status === 'Occupied')
        .forEach(room => addOption(room.room_id, guestNameForRoom(state, room.room_id)));
    Object.entries(state.guests || {}).forEach(([roomId, guestName]) => {
        addOption(roomId, guestName);
    });
    Object.entries(state.guest_details || {}).forEach(([roomId, details]) => {
        addOption(roomId, details && details.name);
    });
    return Array.from(optionsByRoom.values()).sort((a, b) => Number(a.roomId) - Number(b.roomId));
}
function normalizeSearchText(value) {
    return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}
function findCheckoutRoomOptions(query) {
    const q = normalizeSearchText(query);
    if (!q) return checkoutRoomOptions;
    const roomQuery = q.replace(/^room\s+/, '');
    return checkoutRoomOptions
        .filter(o => {
            const roomId = normalizeSearchText(o.roomId);
            const guestName = normalizeSearchText(o.guestName);
            const label = normalizeSearchText(o.label);
            return roomId.includes(roomQuery) || guestName.includes(q) || label.includes(q);
        })
        .sort((a, b) => {
            const aExact = normalizeSearchText(a.roomId) === roomQuery ? 0 : 1;
            const bExact = normalizeSearchText(b.roomId) === roomQuery ? 0 : 1;
            return aExact - bExact;
        });
}
function setCheckoutSearchStatus(count, query) {
    const status = document.getElementById('checkout-search-status');
    if (!status) return;
    const selectedOption = checkoutRoomOptions.find(o => String(o.value) === selectedCheckoutRoomId);
    if (selectedOption) {
        status.textContent = `Selected: ${selectedOption.guestName} — Room ${selectedOption.roomId}`;
        status.classList.remove('error');
        return;
    }
    if (!query) {
        status.textContent = checkoutRoomOptions.length ? `${checkoutRoomOptions.length} guests available for checkout` : 'No guests available for checkout';
        status.classList.remove('error');
        return;
    }
    status.textContent = count === 0 ? 'No guest found. Try room number or full name.' : `${count} guest${count === 1 ? '' : 's'} found`;
    status.classList.toggle('error', count === 0);
}
function updateCheckoutAvailability(count) {
    const submit = document.getElementById('checkout-submit-btn');
    if (submit) submit.disabled = count === 0 || !selectedCheckoutRoomId;
}
function setSelectedCheckoutGuest(option) {
    selectedCheckoutRoomId = option ? String(option.value) : '';
    const hidden = document.getElementById('checkout-room-select');
    if (hidden) hidden.value = selectedCheckoutRoomId;
    const status = document.getElementById('checkout-search-status');
    if (!option) {
        if (status) {
            status.textContent = checkoutRoomOptions.length ? `${checkoutRoomOptions.length} guests available for checkout` : 'No guests available for checkout';
            status.classList.remove('error');
        }
        updateCheckoutAvailability(0);
        return;
    }
    if (status) {
        status.textContent = `Selected: ${option.guestName} — Room ${option.roomId}`;
        status.classList.remove('error');
    }
    updateCheckoutAvailability(1);
}
function clearCheckoutSelection() {
    setSelectedCheckoutGuest(null);
}
function renderCheckoutResults(options, query) {
    const results = document.getElementById('checkout-search-results');
    if (!results) return;
    results.innerHTML = '';
    if (!query) {
        results.classList.add('hidden');
        return;
    }
    results.classList.remove('hidden');
    if (options.length === 0) {
        results.innerHTML = '<div class="search-empty">No active guest matches this search.</div>';
        return;
    }
    options.slice(0, 6).forEach(option => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'search-result';
        btn.innerHTML = `<span><strong>${option.guestName}</strong><small>Room ${option.roomId}</small></span> <span class="search-result-action">Select</span>`;
        btn.title = `${option.guestName} - Room ${option.roomId}`;
        btn.addEventListener('click', () => {
            setSelectedCheckoutGuest(option);
            results.classList.add('hidden');
        });
        results.appendChild(btn);
    });
}
function renderCheckoutRoomOptions() {
    const search = document.getElementById('checkout-room-search');
    const query = normalizeSearchText(search ? search.value : '');
    const filtered = findCheckoutRoomOptions(query);
    renderCheckoutResults(filtered, query);
    setCheckoutSearchStatus(filtered.length, query);
    if (selectedCheckoutRoomId && !checkoutRoomOptions.some(o => String(o.value) === selectedCheckoutRoomId)) {
        setSelectedCheckoutGuest(null);
    } else {
        updateCheckoutAvailability(filtered.length);
    }
}
function clearCheckoutSearch() {
    const search = document.getElementById('checkout-room-search');
    if (search) search.value = '';
    setSelectedCheckoutGuest(null);
    renderCheckoutRoomOptions();
}
function applyCheckoutSearch() {
    const search = document.getElementById('checkout-room-search');
    const query = normalizeSearchText(search ? search.value : '');
    const filtered = findCheckoutRoomOptions(query);
    renderCheckoutRoomOptions();
    if (!query || filtered.length !== 1) return;
    setSelectedCheckoutGuest(filtered[0]);
    document.getElementById('checkout-search-results')?.classList.add('hidden');
}

function findRoomOptions(options, query) {
    const q = normalizeSearchText(query);
    if (!q) return options;
    const roomQuery = q.replace(/^room\s+/, '');
    return options.filter(o => {
        const roomId = normalizeSearchText(o.roomId);
        const guestName = normalizeSearchText(o.guestName);
        const label = normalizeSearchText(o.label);
        return roomId.includes(roomQuery) || guestName.includes(q) || label.includes(q);
    }).sort((a, b) => {
        const aExact = normalizeSearchText(a.roomId) === roomQuery ? 0 : 1;
        const bExact = normalizeSearchText(b.roomId) === roomQuery ? 0 : 1;
        return aExact - bExact;
    });
}
function renderRoomSearchResults(resultsId, options, query, onSelect) {
    const results = document.getElementById(resultsId);
    if (!results) return;
    results.innerHTML = '';
    if (!query) {
        results.classList.add('hidden');
        return;
    }
    results.classList.remove('hidden');
    if (options.length === 0) {
        results.innerHTML = '<div class="search-empty">No occupied room matches this search.</div>';
        return;
    }
    options.slice(0, 6).forEach(option => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'search-result';
        btn.innerHTML = `<span><strong>${option.guestName}</strong><small>Room ${option.roomId}</small></span> <span class="search-result-action">Select</span>`;
        btn.addEventListener('click', () => {
            onSelect(option);
            results.classList.add('hidden');
        });
        results.appendChild(btn);
    });
}
function setOrderRoomStatus(count, query) {
    const status = document.getElementById('order-room-search-status');
    const select = document.getElementById('order-room-select');
    if (!status) return;
    const selected = orderRoomOptions.find(o => select && String(o.value) === String(select.value));
    if (selected && !query) {
        status.textContent = `Selected: ${selected.guestName} — Room ${selected.roomId}`;
        status.classList.remove('error');
        return;
    }
    if (!query) {
        status.textContent = orderRoomOptions.length ? `${orderRoomOptions.length} occupied rooms available` : 'No occupied rooms available';
        status.classList.remove('error');
        return;
    }
    status.textContent = count === 0 ? 'No room or guest found.' : `${count} match${count === 1 ? '' : 'es'} found`;
    status.classList.toggle('error', count === 0);
}
function setSelectedOrderRoom(option) {
    const select = document.getElementById('order-room-select');
    const status = document.getElementById('order-room-search-status');
    if (!select || !option) return;
    select.value = option.value;
    if (status) {
        status.textContent = `Selected: ${option.guestName} — Room ${option.roomId}`;
        status.classList.remove('error');
    }
}
function renderOrderRoomOptions() {
    const search = document.getElementById('order-room-search');
    const query = normalizeSearchText(search ? search.value : '');
    const filtered = findRoomOptions(orderRoomOptions, query);
    renderRoomSearchResults('order-room-search-results', filtered, query, setSelectedOrderRoom);
    setOrderRoomStatus(filtered.length, query);
}
function applyOrderRoomSearch() {
    const search = document.getElementById('order-room-search');
    const query = normalizeSearchText(search ? search.value : '');
    const filtered = findRoomOptions(orderRoomOptions, query);
    renderOrderRoomOptions();
    if (!query || filtered.length !== 1) return;
    setSelectedOrderRoom(filtered[0]);
    document.getElementById('order-room-search-results')?.classList.add('hidden');
}

function findCleaningRoomOptions(query) {
    const q = normalizeSearchText(query);
    return q ? findRoomOptions(cleaningRoomOptions, q) : cleaningRoomOptions;
}
function setCleaningRoomStatus(count, query) {
    const status = document.getElementById('cleaning-room-search-status');
    const select = document.getElementById('cleaning-service-room-select');
    if (!status) return;
    const selected = cleaningRoomOptions.find(o => select && String(o.value) === String(select.value));
    if (selected && !query) {
        status.textContent = `Selected: ${selected.guestName} — Room ${selected.roomId}`;
        status.classList.remove('error');
        return;
    }
    if (!query) {
        status.textContent = cleaningRoomOptions.length ? `${cleaningRoomOptions.length} occupied rooms available` : 'No occupied rooms available';
        status.classList.remove('error');
        return;
    }
    status.textContent = count === 0 ? 'No room or guest found.' : `${count} match${count === 1 ? '' : 'es'} found`;
    status.classList.toggle('error', count === 0);
}
function setSelectedCleaningRoom(option) {
    const select = document.getElementById('cleaning-service-room-select');
    const status = document.getElementById('cleaning-room-search-status');
    if (!select || !option) return;
    select.value = option.value;
    if (status) {
        status.textContent = `Selected: ${option.guestName} — Room ${option.roomId}`;
        status.classList.remove('error');
    }
}
function renderCleaningRoomResults(options, query) {
    const results = document.getElementById('cleaning-room-search-results');
    if (!results) return;
    results.innerHTML = '';
    if (!query) {
        results.classList.add('hidden');
        return;
    }
    results.classList.remove('hidden');
    if (options.length === 0) {
        results.innerHTML = '<div class="search-empty">No occupied room matches this search.</div>';
        return;
    }
    options.slice(0, 6).forEach(option => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'search-result';
        btn.innerHTML = `<span><strong>${option.guestName}</strong><small>Room ${option.roomId}</small></span> <span class="search-result-action">Select</span>`;
        btn.addEventListener('click', () => {
            setSelectedCleaningRoom(option);
            results.classList.add('hidden');
        });
        results.appendChild(btn);
    });
}
function renderCleaningRoomOptions() {
    const search = document.getElementById('cleaning-room-search');
    const query = normalizeSearchText(search ? search.value : '');
    const filtered = findCleaningRoomOptions(query);
    renderCleaningRoomResults(filtered, query);
    setCleaningRoomStatus(filtered.length, query);
}
function applyCleaningRoomSearch() {
    const search = document.getElementById('cleaning-room-search');
    const query = normalizeSearchText(search ? search.value : '');
    const filtered = findCleaningRoomOptions(query);
    renderCleaningRoomOptions();
    if (!query || filtered.length !== 1) return;
    setSelectedCleaningRoom(filtered[0]);
    document.getElementById('cleaning-room-search-results')?.classList.add('hidden');
}
function getFormData(form){const d={};new FormData(form).forEach((v,k)=>{if(v!=='')d[k]=v;});return d;}
function fileToDataUrl(inputId) {
    const input = document.getElementById(inputId);
    const file = input && input.files && input.files[0];
    if (!file) return Promise.resolve('');
    if (!file.type.startsWith('image/')) {
        showToast('Please upload an image file', true);
        return Promise.resolve('');
    }
    if (file.size > 2 * 1024 * 1024) {
        showToast('Image is too large. Use a photo under 2 MB.', true);
        return Promise.resolve('');
    }
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result || '');
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
    });
}
async function requiredImageDataUrl(inputId, message) {
    const input = document.getElementById(inputId);
    const file = input && input.files && input.files[0];
    if (!file) {
        showToast(message, true);
        return '';
    }
    return await fileToDataUrl(inputId);
}
function resetFileInput(inputId) {
    const input = document.getElementById(inputId);
    if (input) input.value = '';
}
function getCheckinFormData(form) {
    const roomFields = ['room_type', 'floor_pref', 'proximity_pref']
        .map(name => form.querySelector(`[name=${name}]`))
        .filter(Boolean);
    const wasDisabled = roomFields.map(field => field.disabled);
    roomFields.forEach(field => { field.disabled = false; });
    const data = getFormData(form);
    roomFields.forEach((field, index) => { field.disabled = wasDisabled[index]; });
    return data;
}

const checkoutRoomSearch = document.getElementById('checkout-room-search');
checkoutRoomSearch?.addEventListener('input', () => {
    clearCheckoutSelection();
    renderCheckoutRoomOptions();
});
checkoutRoomSearch?.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
        e.preventDefault();
        applyCheckoutSearch();
    }
});
document.getElementById('checkout-room-search-btn')?.addEventListener('click', applyCheckoutSearch);

const guestSearchInput = document.getElementById('guest-search');
guestSearchInput?.addEventListener('input', () => {
    guestSearchQuery = guestSearchInput.value || '';
    if (lastState) render(lastState);
});
document.getElementById('guest-search-run')?.addEventListener('click', () => {
    guestSearchQuery = guestSearchInput?.value || '';
    if (lastState) renderGuestManagement(lastState);
});
guestSearchInput?.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
        e.preventDefault();
        guestSearchQuery = guestSearchInput.value || '';
        if (lastState) renderGuestManagement(lastState);
    }
});
document.getElementById('guest-search-clear')?.addEventListener('click', () => {
    guestSearchQuery = '';
    if (guestSearchInput) guestSearchInput.value = '';
    if (lastState) render(lastState);
});
document.querySelectorAll('[data-guest-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
        guestStatusFilter = btn.dataset.guestFilter || 'all';
        document.querySelectorAll('[data-guest-filter]').forEach(b => b.classList.toggle('active', b === btn));
        if (lastState) renderGuestManagement(lastState);
    });
});

// Quick check-in with alternative room type
async function quickCheckin(roomType) {
    hideModal();
    // Show confirmation
    showModal('circle-help', 'Confirm Alternative', `<p>Book a <strong>${roomType}</strong> room instead?</p><div style="display:flex;gap:10px;margin-top:16px"><button onclick="confirmQuickCheckin('${roomType}')" style="flex:1;padding:12px;background:var(--primary);color:white;border:none;border-radius:8px;cursor:pointer;font-size:14px;font-weight:600">Yes, Book ${roomType}</button><button onclick="showAlternativesAgain()" style="flex:1;padding:12px;background:var(--bg);color:var(--text);border:1.5px solid var(--border);border-radius:8px;cursor:pointer;font-size:14px;font-weight:600">Cancel</button></div>`);
    document.getElementById('modal-ok').style.display = 'none';
}

let lastAlternativesHTML = '';
function showAlternativesAgain() {
    hideModal();
    document.getElementById('modal-ok').style.display = '';
    showModal('triangle-alert', 'Room Not Available', lastAlternativesHTML);
}

function guestPortalHtml(res) {
    if (!res || !res.portal) return '';
    const guestUrl = `${location.origin}/guest`;
    return `<div style="margin-top:12px;padding-top:12px;border-top:1px solid var(--border)">
        <div class="detail-row"><span>Guest portal username</span><strong>${escapeHtml(res.portal.username)}</strong></div>
        <div class="detail-row"><span>Temporary password</span><strong>${escapeHtml(res.portal.temporary_password)}</strong></div>
        <div class="detail-row"><span>Guest portal link</span><strong>${escapeHtml(guestUrl)}</strong></div>
        <p style="font-size:12px;color:var(--text-muted);margin-top:10px">Give this login to the guest. The room is linked automatically when they order services.</p>
    </div>`;
}

async function confirmQuickCheckin(roomType) {
    hideModal();
    document.getElementById('modal-ok').style.display = '';
    const form = document.getElementById('form-checkin');
    const data = getCheckinFormData(form);
    delete data.requested_room_id;
    data.room_type = roomType;
    if(data.floor_pref) data.floor_pref = parseInt(data.floor_pref);
    if(!data.proximity_pref) delete data.proximity_pref;
    data.nights = parseInt(data.nights) || 2;
    const res = await apiPost('/api/check-in', data);
    if(res){
        if(lastState.rooms[res.room.room_id])lastState.rooms[res.room.room_id].status='Occupied';
        if(!lastState.guests)lastState.guests={};lastState.guests[String(res.room.room_id)]=res.guest.name;
        if(!lastState.guest_details)lastState.guest_details={};
        lastState.guest_details[String(res.room.room_id)]={
            guest_id: res.guest.guest_id,
            name: res.guest.name,
            email: res.guest.email || '',
            phone: res.guest.phone || '',
            nights: res.guest.nights,
            is_vip: res.guest.is_vip,
            stay_count: res.guest.stay_count,
        };
        checkinHistory.push({name:res.guest.name, room:res.room.room_id, time:new Date().toLocaleString()});
        render(lastState);
        showModal('circle-check','Guest Checked In',`<div class="detail-row"><span>Guest</span><strong>${res.guest.name}</strong></div><div class="detail-row"><span>Room</span><strong>${res.room.room_id}</strong></div><div class="detail-row"><span>Type</span><strong>${res.room.room_type}</strong></div><div class="detail-row"><span>Floor</span><strong>${res.room.floor}</strong></div><div class="detail-row"><span>Rate</span><strong>$${res.room.rate}/night</strong></div><div class="detail-row"><span>Nights</span><strong>${res.guest.nights}</strong></div>${guestPortalHtml(res)}`);
        form.reset();
        unlockCheckinRoomFields();
    }
}

// Check In
document.getElementById('form-checkin').addEventListener('submit', async e => {
    e.preventDefault();
    const data=getCheckinFormData(e.target);
    if(data.requested_room_id)data.requested_room_id=parseInt(data.requested_room_id);
    if(data.floor_pref)data.floor_pref=parseInt(data.floor_pref); if(!data.proximity_pref)delete data.proximity_pref; data.nights=parseInt(data.nights);
    // Try check-in
    try {
        const r = await fetch('/api/check-in',{method:'POST',headers:authHeaders({'Content-Type':'application/json'}),body:JSON.stringify(data)});
        const res = await r.json();
        if(!r.ok) {
            const errMsg = res.error || res.detail || 'Failed';
            // Check if alternatives are mentioned
            if (errMsg.includes('Alternative available:')) {
                const altMatch = errMsg.match(/Alternative available: (.+)\./);
                const alternatives = altMatch ? altMatch[1].split(', ') : [];
                let btns = alternatives.map(t => `<button onclick="quickCheckin('${t}')" style="margin:4px;padding:10px 20px;background:var(--primary);color:white;border:none;border-radius:8px;cursor:pointer;font-size:14px;font-weight:600">${t.charAt(0).toUpperCase()+t.slice(1)}</button>`).join('');
                lastAlternativesHTML = `<p>${errMsg}</p><div style="margin-top:16px"><p style="font-weight:600;margin-bottom:8px">Book alternative:</p>${btns}</div>`;
                showModal('triangle-alert', 'Room Not Available', lastAlternativesHTML);
            } else {
                showModal('circle-x','Error',`<p>${errMsg}</p>`);
            }
            return;
        }
        if(lastState.rooms[res.room.room_id])lastState.rooms[res.room.room_id].status='Occupied';
        if(!lastState.guests)lastState.guests={};lastState.guests[String(res.room.room_id)]=res.guest.name;
        var now = new Date();
        var dateStr = now.toLocaleDateString('en-US',{month:'numeric',day:'numeric',year:'numeric'}) + ', ' + now.toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit',second:'2-digit',hour12:true});
        checkinHistory.push({name:res.guest.name, room:res.room.room_id, time:dateStr});
        render(lastState);
        if(!lastState.guest_details)lastState.guest_details={};
        lastState.guest_details[String(res.room.room_id)]={
            guest_id: res.guest.guest_id,
            name:res.guest.name,
            email: res.guest.email || '',
            phone: res.guest.phone || '',
            nights:res.guest.nights,
            is_vip:res.guest.is_vip,
            stay_count:res.guest.stay_count
        };
        const vipNote = res.guest.is_vip ? `<div class="detail-row"><span>Loyalty</span><strong>${iconHtml('star', 'inline-icon')} VIP (10% discount)</strong></div>` : `<div class="detail-row"><span>Stays completed</span><strong>${res.guest.stay_count}</strong></div>`;
        showModal('circle-check','Guest Checked In',`<div class="detail-row"><span>Guest</span><strong>${res.guest.name}</strong></div>${vipNote}<div class="detail-row"><span>Room</span><strong>${res.room.room_id}</strong></div><div class="detail-row"><span>Type</span><strong>${res.room.room_type}</strong></div><div class="detail-row"><span>Floor</span><strong>${res.room.floor}</strong></div><div class="detail-row"><span>Rate</span><strong>$${res.room.rate}/night</strong></div><div class="detail-row"><span>Nights</span><strong>${res.guest.nights}</strong></div><div class="detail-row"><span>Check-in Time</span><strong>${dateStr}</strong></div>${guestPortalHtml(res)}`);
        e.target.reset();
        unlockCheckinRoomFields();
    } catch(err) { showModal('circle-x','Connection Error',`<p>${err.message}</p>`); }
});

// Check Out
let pendingCheckoutData = null;

function showCheckoutConfirmation(data, preview = null) {
    const guestName = lastState.guests[String(data.room_id)]||'Guest';
    pendingCheckoutData = data;
    document.getElementById('modal-ok').style.display='none';
    showModal('triangle-alert', 'Confirm Check-Out', `
        <div class="detail-row"><span>Guest</span><strong>${guestName}</strong></div>
        <div class="detail-row"><span>Room</span><strong>${data.room_id}</strong></div>
        ${formatCheckoutPreviewHtml(preview)}
        <div class="modal-actions">
            <button type="button" class="btn btn-danger" onclick="confirmCheckoutNow()">Confirm Check-Out</button>
            <button type="button" class="btn btn-secondary" onclick="cancelCheckoutConfirm()">Cancel</button>
        </div>
    `);
}

function cancelCheckoutConfirm() {
    pendingCheckoutData = null;
    hideModal();
}

async function confirmCheckoutNow() {
    if (!pendingCheckoutData) return hideModal();
    const data = pendingCheckoutData;
    const overrideInput = document.getElementById('checkout-late-fee-override');
    if (overrideInput) data.late_fee_override = Math.max(0, parseFloat(overrideInput.value || '0') || 0);
    pendingCheckoutData = null;
    const res = await apiPost('/api/check-out', data);
    if(res){
        if(lastState.rooms[data.room_id])lastState.rooms[data.room_id].status='Dirty';
        delete lastState.guests[String(data.room_id)];
        if (lastState.guest_details) delete lastState.guest_details[String(data.room_id)];
        checkoutHistory.push({name:res.guest_name, room:res.room_id, extra:`· $${res.bill.total}`, time:new Date().toLocaleString(), bill:res.bill});
        clearCheckoutSearch();
        await refreshGuestManagement();
        render(lastState);
        document.getElementById('modal-ok').style.display='';
        showModal('receipt-text','Invoice', formatBillDetailHtml(res.bill, res.guest_name, res.room_id));
    }
}

document.getElementById('form-checkout').addEventListener('submit', async e => {
    e.preventDefault();
    if (document.activeElement && document.activeElement.id === 'checkout-room-search') {
        applyCheckoutSearch();
        return;
    }
    const searchQuery = normalizeSearchText(document.getElementById('checkout-room-search')?.value);
    if (searchQuery) {
        const matches = findCheckoutRoomOptions(searchQuery);
        renderCheckoutRoomOptions();
        if (matches.length === 0) return showToast('No guest found for that search', true);
    }
    if (!selectedCheckoutRoomId) return showToast('Select a guest from the search results', true);
    const data=getFormData(e.target); data.room_id=parseInt(data.room_id);
    data.checkout_at = checkoutTimestamp();
    if(!data.room_id)return showToast('Select a room',true);
    const preview = await apiPost('/api/bill-preview', data, true);
    showCheckoutConfirmation(data, preview);
});

// Order - Menu Grid
const menuData = {
    food: [
        {id:'coffee',icon:'coffee',name:'Coffee',price:4.50},{id:'tea',icon:'cup-soda',name:'Tea',price:3.50},
        {id:'sandwich',icon:'sandwich',name:'Sandwich',price:8.00},{id:'burger',icon:'utensils',name:'Burger',price:12.00},
        {id:'pizza',icon:'pizza',name:'Pizza',price:14.00},{id:'salad',icon:'salad',name:'Salad',price:9.00},
        {id:'water',icon:'glass-water',name:'Water',price:2.50},{id:'juice',icon:'glass-water',name:'Juice',price:5.00},
        {id:'pasta',icon:'utensils',name:'Pasta',price:11.00},{id:'steak',icon:'beef',name:'Steak',price:22.00},
        {id:'soup',icon:'soup',name:'Soup',price:7.00},{id:'fries',icon:'utensils',name:'Fries',price:5.50},
        {id:'ice_cream',icon:'ice-cream-bowl',name:'Ice Cream',price:6.00},{id:'cake',icon:'cake-slice',name:'Cake',price:8.50},
        {id:'omelette',icon:'egg-fried',name:'Omelette',price:7.50},{id:'sushi',icon:'fish',name:'Sushi',price:18.00}
    ],
    amenities: [
        {id:'towel',icon:'bath',name:'Towel',price:0},{id:'shampoo',icon:'droplets',name:'Shampoo',price:0},
        {id:'soap',icon:'sparkles',name:'Soap',price:0},{id:'pillow',icon:'bed',name:'Pillow',price:0},
        {id:'blanket',icon:'bed',name:'Blanket',price:0},{id:'iron',icon:'shirt',name:'Iron',price:0},
        {id:'hairdryer',icon:'wind',name:'Hair Dryer',price:0},{id:'toothbrush',icon:'brush',name:'Toothbrush',price:0},
        {id:'razor',icon:'scissors',name:'Razor',price:0},{id:'comb',icon:'sparkles',name:'Comb',price:0},
        {id:'sewing_kit',icon:'scissors',name:'Sewing Kit',price:0},{id:'umbrella',icon:'umbrella',name:'Umbrella',price:0}
    ],
    minibar: [
        {id:'minibar_beer',icon:'beer',name:'Beer',price:6.00},{id:'minibar_wine',icon:'wine',name:'Wine',price:12.00},
        {id:'minibar_snack',icon:'cookie',name:'Snack',price:4.00},{id:'minibar_cola',icon:'cup-soda',name:'Cola',price:3.50},
        {id:'minibar_whiskey',icon:'glass-water',name:'Whiskey',price:15.00},{id:'minibar_champagne',icon:'wine',name:'Champagne',price:25.00},
        {id:'minibar_nuts',icon:'package',name:'Nuts',price:4.50},{id:'minibar_chips',icon:'package',name:'Chips',price:3.50}
    ],
    services: [
        {id:'taxi',icon:'car-taxi-front',name:'Taxi',price:0},{id:'wake_up',icon:'alarm-clock',name:'Wake-up Call',price:0},
        {id:'laundry',icon:'washing-machine',name:'Laundry',price:10.00},{id:'parking',icon:'square-parking',name:'Parking',price:8.00},
        {id:'dry_cleaning',icon:'shirt',name:'Dry Cleaning',price:18.00},{id:'spa',icon:'sparkles',name:'Spa / Massage',price:50.00},
        {id:'babysitting',icon:'baby',name:'Babysitting',price:25.00},{id:'maintenance_issue',icon:'wrench',name:'Maintenance Issue',price:0}
    ]
};

const ROOM_SUPPLY_ITEMS = [
    { id: 'towel', icon: 'bath', name: 'Towel', hint: 'Bath / hand towel' },
    { id: 'bath_mat', icon: 'bath', name: 'Bath Mat', hint: 'Bathroom floor mat' },
    { id: 'toilet_paper', icon: 'scroll', name: 'Toilet Paper', hint: 'Bathroom essential' },
    { id: 'shampoo', icon: 'droplets', name: 'Shampoo', hint: 'Hair wash' },
    { id: 'conditioner', icon: 'droplets', name: 'Conditioner', hint: 'Hair conditioner' },
    { id: 'body_wash', icon: 'shower-head', name: 'Body Wash', hint: 'Shower gel' },
    { id: 'soap', icon: 'sparkles', name: 'Soap', hint: 'Bathroom soap' },
    { id: 'toothbrush', icon: 'brush', name: 'Toothbrush', hint: 'Dental kit' },
    { id: 'shower_cap', icon: 'shower-head', name: 'Shower Cap', hint: 'Bathroom amenity' },
    { id: 'pillow', icon: 'bed', name: 'Pillow', hint: 'Extra pillow' },
    { id: 'blanket', icon: 'bed', name: 'Blanket', hint: 'Extra blanket' },
];

function updateSupplyTotal() {
    const totalEl = document.getElementById('hk-supply-total');
    const inputs = Array.from(document.querySelectorAll('.supply-qty-input'));
    const total = inputs.reduce((sum, input) => sum + Math.max(0, parseInt(input.value || '0', 10) || 0), 0);
    if (totalEl) totalEl.textContent = `${total} item${total === 1 ? '' : 's'}`;
}

function setSupplyQty(itemId, nextValue) {
    const input = document.querySelector(`.supply-qty-input[data-supply-id="${CSS.escape(itemId)}"]`);
    if (!input) return;
    const qty = Math.max(0, Math.min(20, parseInt(nextValue || '0', 10) || 0));
    input.value = String(qty);
    input.closest('.supply-qty-card')?.classList.toggle('selected', qty > 0);
    updateSupplyTotal();
}

function renderSupplyPicker() {
    const picker = document.getElementById('hk-supply-picker');
    if (!picker) return;
    picker.innerHTML = ROOM_SUPPLY_ITEMS.map(item => `
        <div class="supply-qty-card" data-supply-id="${escapeHtml(item.id)}">
            <div class="supply-qty-main">
                <span class="supply-qty-icon">${iconHtml(item.icon, 'supply-qty-svg')}</span>
                <span>
                    <strong>${escapeHtml(item.name)}</strong>
                    <small>${escapeHtml(item.hint)}</small>
                </span>
            </div>
            <div class="supply-stepper" aria-label="${escapeHtml(item.name)} quantity">
                <button type="button" class="supply-step" data-action="decrement" data-supply-id="${escapeHtml(item.id)}">−</button>
                <input class="supply-qty-input" data-supply-id="${escapeHtml(item.id)}" type="number" min="0" max="20" value="0" inputmode="numeric">
                <button type="button" class="supply-step" data-action="increment" data-supply-id="${escapeHtml(item.id)}">+</button>
            </div>
        </div>
    `).join('');
    picker.addEventListener('click', e => {
        const button = e.target.closest('.supply-step');
        if (!button) return;
        const input = picker.querySelector(`.supply-qty-input[data-supply-id="${CSS.escape(button.dataset.supplyId)}"]`);
        const current = parseInt(input?.value || '0', 10) || 0;
        setSupplyQty(button.dataset.supplyId, current + (button.dataset.action === 'increment' ? 1 : -1));
    });
    picker.addEventListener('input', e => {
        if (!e.target.classList.contains('supply-qty-input')) return;
        setSupplyQty(e.target.dataset.supplyId, e.target.value);
    });
    updateSupplyTotal();
    refreshUiIcons();
}

function selectedSupplyItems() {
    return ROOM_SUPPLY_ITEMS.map(item => {
        const input = document.querySelector(`.supply-qty-input[data-supply-id="${CSS.escape(item.id)}"]`);
        const qty = Math.max(0, Math.min(20, parseInt(input?.value || '0', 10) || 0));
        return qty > 0 ? { id: item.id, name: item.name, qty } : null;
    }).filter(Boolean);
}

function resetSupplyPicker() {
    document.querySelectorAll('.supply-qty-input').forEach(input => setSupplyQty(input.dataset.supplyId, 0));
}

renderSupplyPicker();

const KITCHEN_ITEM_IDS = new Set([
    ...menuData.food.map(item => item.id),
    ...menuData.minibar.map(item => item.id),
]);
let currentCategory = 'food';
let orderCart = [];

function isKitchenOrder(order) {
    if (order.route) return order.route === 'kitchen';
    return (order.items || []).some(item => KITCHEN_ITEM_IDS.has(item.name));
}

const ITEM_ROUTE_MAP = {
    coffee: 'kitchen', tea: 'kitchen', sandwich: 'kitchen', burger: 'kitchen', pizza: 'kitchen', salad: 'kitchen',
    water: 'kitchen', juice: 'kitchen', pasta: 'kitchen', steak: 'kitchen', soup: 'kitchen', fries: 'kitchen',
    ice_cream: 'kitchen', cake: 'kitchen', omelette: 'kitchen', sushi: 'kitchen',
    minibar_beer: 'minibar', minibar_wine: 'minibar', minibar_snack: 'minibar', minibar_cola: 'minibar',
    minibar_whiskey: 'minibar', minibar_champagne: 'minibar', minibar_nuts: 'minibar', minibar_chips: 'minibar',
    towel: 'attendant', bath_mat: 'attendant', toilet_paper: 'attendant', shampoo: 'attendant',
    conditioner: 'attendant', body_wash: 'attendant', soap: 'attendant', toothbrush: 'attendant',
    shower_cap: 'attendant', pillow: 'attendant', blanket: 'attendant',
    iron: 'attendant', hairdryer: 'attendant', razor: 'attendant', comb: 'attendant',
    sewing_kit: 'attendant', umbrella: 'attendant', restock_supply: 'attendant',
    taxi: 'concierge', taxi_airport: 'concierge', taxi_city: 'concierge', wake_up: 'concierge', parking: 'concierge',
    checkout_request: 'concierge', extend_stay_request: 'concierge',
    laundry: 'laundry', dry_cleaning: 'laundry',
    spa: 'spa', spa_massage_30: 'spa', spa_massage_60: 'spa', spa_facial: 'spa', spa_full_body: 'spa',
    babysitting: 'guest_relations',
};

function routeForItemId(id) {
    return ITEM_ROUTE_MAP[String(id || '').toLowerCase()] || 'attendant';
}

function orderRouteLabel(route) {
    const labels = {
        kitchen: 'Kitchen → Courier',
        attendant: 'Amenities Attendant',
        minibar: 'Minibar Attendant',
        laundry: 'Laundry / Housekeeping',
        concierge: 'Front Desk / Concierge',
        spa: 'Spa Reception',
        guest_relations: 'Guest Relations',
        guest_services: 'Guest Services Coordinator',
    };
    return labels[route] || 'Guest Services Desk';
}

function openGuestServiceItem(itemId) {
    if (itemId === 'room_cleaning') {
        return addToCart({ id: 'room_cleaning', icon: 'spray-can', name: 'Room Cleaning', price: 0 });
    }
    if (itemId === 'maintenance_issue') {
        return addToCart({ id: 'maintenance_issue', icon: 'wrench', name: 'Maintenance Issue', price: 0 });
    }
    const item = Object.values(menuData).flat().find(x => x.id === itemId);
    if (item) addToCart(item);
}

function defaultServiceNote(itemId) {
    const route = routeForItemId(itemId);
    if (route === 'attendant') return 'Amenities attendant will deliver this item to the room.';
    if (route === 'minibar') return 'Minibar attendant will replenish this item.';
    if (route === 'laundry') return 'Laundry team will collect or process this request.';
    if (route === 'concierge') return 'Front Desk / Concierge will handle this request.';
    if (route === 'spa') return 'Spa reception will confirm the appointment with the guest.';
    if (route === 'guest_relations') return 'Guest Relations will arrange approved staff.';
    return undefined;
}

function showCategory(cat, btn) {
    currentCategory = cat;
    document.querySelectorAll('.cat-btn').forEach(b=>b.classList.remove('active'));
    if(btn) btn.classList.add('active');
    renderMenu();
}

function renderMenu() {
    const grid = document.getElementById('menu-grid');
    if(!grid) return;
    grid.innerHTML = '';
    const items = menuData[currentCategory];
    if(!items) return;
    items.forEach(item => {
        const inCart = orderCart.find(c=>c.id===item.id);
        const div = document.createElement('div');
        div.className = `menu-item ${inCart?'selected':''}`;
        div.onclick = () => addToCart(item);
        div.innerHTML = `<div class="item-icon">${iconHtml(item.icon, 'item-icon-svg')}</div><div class="item-name">${item.name}</div><div class="item-price">${item.price>0?'$'+item.price.toFixed(2):'Free'}</div>`;
        grid.appendChild(div);
    });
    refreshUiIcons();
}

function occupiedRoomOptionsHtml() {
    const rooms = Object.values(lastState.rooms || {})
        .filter(r => r.status === 'Occupied')
        .sort((a, b) => a.room_id - b.room_id);
    if (rooms.length === 0) return '';
    const orderSel = document.getElementById('order-room-select');
    const preferred = orderSel && orderSel.value ? orderSel.value : String(rooms[0].room_id);
    return rooms.map(r => {
        const label = `Room ${r.room_id} — ${lastState.guests[String(r.room_id)] || 'Guest'}`;
        const sel = String(r.room_id) === String(preferred) ? ' selected' : '';
        return `<option value="${r.room_id}"${sel}>${label}</option>`;
    }).join('');
}

function addToCart(item) {
    if (item.id === 'maintenance_issue') {
        showModal('wrench', 'Report Maintenance Issue', `<p style="margin-bottom:16px;color:#64748b">Report a room problem. It is routed to the right maintenance specialist automatically.</p>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:12px">
                <div><label style="font-size:12px;font-weight:600;color:#64748b;display:block;margin-bottom:6px">Urgency</label><select id="guest-maint-urgency" style="width:100%;padding:12px;border:1.5px solid #e5e7eb;border-radius:8px;font-size:14px"><option value="Normal">Normal — Today</option><option value="High">High — Within 1hr</option><option value="Critical">Critical — Immediate</option><option value="Low">Low — When available</option></select></div>
                <div><label style="font-size:12px;font-weight:600;color:#64748b;display:block;margin-bottom:6px">Room</label><input value="Room ${escapeHtml(currentUser.room_id || '')}" disabled style="width:100%;padding:12px;border:1.5px solid #e5e7eb;border-radius:8px;font-size:14px;background:#f8fafc"></div>
            </div>
            <label style="font-size:12px;font-weight:600;color:#64748b;display:block;margin-bottom:6px">Problem description</label>
            <textarea id="guest-maint-desc" rows="3" placeholder="e.g. AC not cooling, shower leaking, light not working" style="width:100%;padding:12px;border:1.5px solid #e5e7eb;border-radius:8px;font-family:inherit;font-size:14px;resize:vertical;margin-bottom:12px"></textarea>
            <label style="font-size:12px;font-weight:600;color:#64748b;display:block;margin-bottom:6px">Photo (optional)</label>
            <input type="file" id="guest-maint-photo" accept="image/*" style="width:100%;padding:10px;border:1.5px solid #e5e7eb;border-radius:8px;margin-bottom:16px">
            <div style="display:flex;gap:10px"><button type="button" onclick="confirmGuestMaintenance()" style="flex:1;padding:12px;background:#4f46e5;color:white;border:none;border-radius:8px;cursor:pointer;font-weight:600">Send to Maintenance</button><button type="button" onclick="hideModal()" style="flex:1;padding:12px;background:#f3f4f6;color:#374151;border:1.5px solid #e5e7eb;border-radius:8px;cursor:pointer;font-weight:600">Cancel</button></div>`);
        document.getElementById('modal-ok').style.display = 'none';
        return;
    }
    if (item.id === 'room_cleaning') {
        const roomOpts = occupiedRoomOptionsHtml();
        if (!roomOpts) {
            showToast('No occupied rooms — check in a guest first', true);
            return;
        }
        showModal('spray-can', 'Room Cleaning', `<div style="margin-bottom:14px"><label style="font-size:12px;font-weight:600;color:#64748b;display:block;margin-bottom:6px">Room</label><select id="cleaning-room-modal-select" style="width:100%;padding:12px;border:1.5px solid #e5e7eb;border-radius:8px;font-size:14px">${roomOpts}</select></div>
            <p style="margin-bottom:12px;color:#64748b">Request standard in-room cleaning. Housekeeping receives it for this occupied room.</p>
            <div style="display:flex;flex-direction:column;gap:10px;margin-bottom:12px">
                <div id="clean-opt-refresh" style="border:1.5px solid #4f46e5;background:#eef2ff;border-radius:10px;padding:14px;">
                    <div style="display:flex;justify-content:space-between;align-items:center">
                        <div><strong style="font-size:14px">${iconHtml('spray-can', 'inline-service-icon')} Room Cleaning</strong><div style="font-size:12px;color:#64748b;margin-top:4px">Bathroom, towels, trash · Guest stays in room</div></div>
                        <span style="font-size:18px;font-weight:700;color:#22c55e">Free</span>
                    </div>
                </div>
            </div>
            <label style="font-size:12px;font-weight:600;color:#64748b;display:block;margin-bottom:6px">Additional notes (optional)</label>
            <textarea id="cleaning-notes-input" rows="2" placeholder="e.g. Please come after 2 PM, extra pillows" style="width:100%;padding:10px;border:1.5px solid #e5e7eb;border-radius:8px;font-family:inherit;font-size:13px;resize:vertical;margin-bottom:12px"></textarea>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px">
                <div><label style="font-size:12px;font-weight:600;color:#64748b;display:block;margin-bottom:6px">Preferred start</label><input type="time" id="cleaning-start-time" style="width:100%;padding:12px;border:1.5px solid #e5e7eb;border-radius:8px;font-size:14px"></div>
                <div><label style="font-size:12px;font-weight:600;color:#64748b;display:block;margin-bottom:6px">Preferred end</label><input type="time" id="cleaning-end-time" style="width:100%;padding:12px;border:1.5px solid #e5e7eb;border-radius:8px;font-size:14px"></div>
            </div>
            <div style="margin-bottom:12px">
                <label style="font-size:12px;font-weight:600;color:#64748b;display:block;margin-bottom:6px">Room photo (optional)</label>
                <input type="file" id="cleaning-guest-photo" accept="image/*" style="width:100%;padding:10px;border:1.5px solid #e5e7eb;border-radius:8px;font-size:13px">
            </div>
            <input type="hidden" id="cleaning-selected" value="refresh">
            <p style="font-size:11px;color:#9ca3af;margin-bottom:16px">Post-checkout cleaning remains under Housekeeping and is not requested by the guest.</p>
            <div style="display:flex;gap:10px"><button type="button" onclick="confirmRoomCleaning()" style="flex:1;padding:12px;background:#4f46e5;color:white;border:none;border-radius:8px;cursor:pointer;font-weight:600">Request Cleaning</button><button type="button" onclick="hideModal()" style="flex:1;padding:12px;background:#f3f4f6;color:#374151;border:1.5px solid #e5e7eb;border-radius:8px;cursor:pointer;font-weight:600">Cancel</button></div>`);
        document.getElementById('modal-ok').style.display = 'none';
        selectCleaningOption('refresh');
        return;
    }
    if(item.id === 'wake_up') {
        // Show date+time picker for wake-up call
        var existing = orderCart.find(c=>c.id==='wake_up');
        var defaultTime = existing ? existing.wakeTime || '07:00' : '07:00';
        var tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate()+1);
        var defaultDate = existing ? existing.wakeDate || tomorrow.toISOString().split('T')[0] : tomorrow.toISOString().split('T')[0];
        showModal('alarm-clock','Wake-up Call',`<p style="margin-bottom:16px;color:#64748b">Select date and time for the wake-up call:</p>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:16px">
                <div><label style="font-size:12px;font-weight:600;color:#64748b;display:block;margin-bottom:6px">Date</label><input type="date" id="wakeup-date-input" value="${defaultDate}" style="width:100%;padding:12px;border:1.5px solid #e5e7eb;border-radius:8px;font-size:14px"></div>
                <div><label style="font-size:12px;font-weight:600;color:#64748b;display:block;margin-bottom:6px">Time</label><select id="wakeup-time-input" style="width:100%;padding:12px;border:1.5px solid #e5e7eb;border-radius:8px;font-size:14px">
                    <option value="05:00">5:00 AM</option><option value="05:30">5:30 AM</option>
                    <option value="06:00">6:00 AM</option><option value="06:30">6:30 AM</option>
                    <option value="07:00" selected>7:00 AM</option><option value="07:30">7:30 AM</option>
                    <option value="08:00">8:00 AM</option><option value="08:30">8:30 AM</option>
                    <option value="09:00">9:00 AM</option><option value="09:30">9:30 AM</option>
                    <option value="10:00">10:00 AM</option><option value="10:30">10:30 AM</option>
                    <option value="11:00">11:00 AM</option><option value="11:30">11:30 AM</option>
                    <option value="12:00">12:00 PM</option>
                </select></div>
            </div>
            <div style="display:flex;gap:10px"><button onclick="confirmWakeUp()" style="flex:1;padding:12px;background:#4f46e5;color:white;border:none;border-radius:8px;cursor:pointer;font-weight:600">Confirm</button><button onclick="hideModal()" style="flex:1;padding:12px;background:#f3f4f6;color:#374151;border:1.5px solid #e5e7eb;border-radius:8px;cursor:pointer;font-weight:600">Cancel</button></div>`);
        document.getElementById('modal-ok').style.display='none';
        if(defaultTime) { var sel=document.getElementById('wakeup-time-input'); if(sel) sel.value=defaultTime; }
        return;
    }
    if(item.id === 'taxi') {
        showModal('car-taxi-front','Book Taxi / Transfer',`<p style="margin-bottom:16px;color:#64748b">Real hotel taxi requests need destination and pickup details.</p>
            <div style="display:flex;flex-direction:column;gap:10px;margin-bottom:16px">
                <div onclick="selectTaxiOption('airport')" id="taxi-opt-airport" style="border:1.5px solid #e5e7eb;border-radius:10px;padding:14px;cursor:pointer;transition:all 0.2s">
                    <div style="display:flex;justify-content:space-between;align-items:center">
                        <div><strong style="font-size:14px">${iconHtml('plane', 'inline-service-icon')} Airport Transfer</strong><div style="font-size:12px;color:#64748b;margin-top:4px">Fixed rate · Charged to room bill</div></div>
                        <span style="font-size:18px;font-weight:700;color:#4f46e5">$40</span>
                    </div>
                </div>
                <div onclick="selectTaxiOption('city')" id="taxi-opt-city" style="border:1.5px solid #e5e7eb;border-radius:10px;padding:14px;cursor:pointer;transition:all 0.2s">
                    <div style="display:flex;justify-content:space-between;align-items:center">
                        <div><strong style="font-size:14px">${iconHtml('car-taxi-front', 'inline-service-icon')} City Ride</strong><div style="font-size:12px;color:#64748b;margin-top:4px">Estimated by distance · Destination required</div></div>
                        <span style="font-size:18px;font-weight:700;color:#22c55e">Quote</span>
                    </div>
                </div>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:12px">
                <div><label style="font-size:12px;font-weight:600;color:#64748b;display:block;margin-bottom:6px">Pickup time</label><input type="datetime-local" id="taxi-pickup-time" style="width:100%;padding:12px;border:1.5px solid #e5e7eb;border-radius:8px;font-size:14px"></div>
                <div><label style="font-size:12px;font-weight:600;color:#64748b;display:block;margin-bottom:6px">Passengers</label><input type="number" id="taxi-passengers" min="1" max="8" value="1" style="width:100%;padding:12px;border:1.5px solid #e5e7eb;border-radius:8px;font-size:14px"></div>
            </div>
            <div style="margin-bottom:12px">
                <label id="taxi-destination-label" style="font-size:12px;font-weight:600;color:#64748b;display:block;margin-bottom:6px">Destination / terminal</label>
                <input id="taxi-destination-input" placeholder="Airport terminal, flight number, or city address" style="width:100%;padding:12px;border:1.5px solid #e5e7eb;border-radius:8px;font-size:14px">
            </div>
            <div id="taxi-distance-row" style="display:none;margin-bottom:12px">
                <label style="font-size:12px;font-weight:600;color:#64748b;display:block;margin-bottom:6px">Distance (km)</label>
                <input type="number" id="taxi-distance-km" min="0.5" max="200" step="0.1" placeholder="e.g. 12.5" oninput="updateTaxiFarePreview()" style="width:100%;padding:12px;border:1.5px solid #e5e7eb;border-radius:8px;font-size:14px">
            </div>
            <div id="taxi-fare-preview" style="background:#f8fafc;border:1.5px solid #e5e7eb;border-radius:8px;padding:12px;margin-bottom:12px;display:flex;justify-content:space-between;align-items:center">
                <span style="color:#64748b;font-size:13px">Estimated fare</span>
                <strong style="color:#4f46e5;font-size:18px">$40.00</strong>
            </div>
            <div style="margin-bottom:16px">
                <label style="font-size:12px;font-weight:600;color:#64748b;display:block;margin-bottom:6px">Notes (optional)</label>
                <input id="taxi-notes-input" placeholder="e.g. child seat, large luggage" style="width:100%;padding:12px;border:1.5px solid #e5e7eb;border-radius:8px;font-size:14px">
            </div>
            <input type="hidden" id="taxi-selected" value="airport">
            <div style="display:flex;gap:10px"><button onclick="confirmTaxi()" style="flex:1;padding:12px;background:#4f46e5;color:white;border:none;border-radius:8px;cursor:pointer;font-weight:600">Book Taxi</button><button onclick="hideModal()" style="flex:1;padding:12px;background:#f3f4f6;color:#374151;border:1.5px solid #e5e7eb;border-radius:8px;cursor:pointer;font-weight:600">Cancel</button></div>`);
        document.getElementById('modal-ok').style.display='none';
        selectTaxiOption('airport');
        const pickup = document.getElementById('taxi-pickup-time');
        if (pickup) {
            const d = new Date(Date.now() + 60 * 60 * 1000);
            d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
            pickup.value = d.toISOString().slice(0, 16);
        }
        return;
    }
    if(item.id === 'spa') {
        // Show spa package picker
        showModal('sparkles','Spa Booking',`<p style="margin-bottom:16px;color:#64748b">Select spa package:</p>
            <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:16px">
                <div onclick="selectSpaOption(this,'massage_30',40)" class="spa-opt" style="border:1.5px solid #4f46e5;background:#eef2ff;border-radius:10px;padding:12px;cursor:pointer;display:flex;justify-content:space-between;align-items:center">
                    <div><strong>${iconHtml('sparkles', 'inline-service-icon')} Massage (30 min)</strong><div style="font-size:11px;color:#64748b;margin-top:2px">Relaxing back & shoulder massage</div></div>
                    <span style="font-weight:700;color:#4f46e5">$40</span>
                </div>
                <div onclick="selectSpaOption(this,'massage_60',70)" class="spa-opt" style="border:1.5px solid #e5e7eb;border-radius:10px;padding:12px;cursor:pointer;display:flex;justify-content:space-between;align-items:center">
                    <div><strong>${iconHtml('sparkles', 'inline-service-icon')} Massage (60 min)</strong><div style="font-size:11px;color:#64748b;margin-top:2px">Full body deep tissue massage</div></div>
                    <span style="font-weight:700;color:#4f46e5">$70</span>
                </div>
                <div onclick="selectSpaOption(this,'facial',50)" class="spa-opt" style="border:1.5px solid #e5e7eb;border-radius:10px;padding:12px;cursor:pointer;display:flex;justify-content:space-between;align-items:center">
                    <div><strong>${iconHtml('sparkles', 'inline-service-icon')} Facial Treatment</strong><div style="font-size:11px;color:#64748b;margin-top:2px">Deep cleansing & hydration facial</div></div>
                    <span style="font-weight:700;color:#4f46e5">$50</span>
                </div>
                <div onclick="selectSpaOption(this,'full_body',120)" class="spa-opt" style="border:1.5px solid #e5e7eb;border-radius:10px;padding:12px;cursor:pointer;display:flex;justify-content:space-between;align-items:center">
                    <div><strong>${iconHtml('sparkles', 'inline-service-icon')} Full Body Spa</strong><div style="font-size:11px;color:#64748b;margin-top:2px">Massage + facial + sauna (2 hours)</div></div>
                    <span style="font-weight:700;color:#4f46e5">$120</span>
                </div>
            </div>
            <input type="hidden" id="spa-selected" value="massage_30">
            <input type="hidden" id="spa-price" value="40">
            <input type="hidden" id="spa-label" value="Massage (30 min)">
            <p style="font-size:11px;color:#9ca3af;margin-bottom:16px">Charged to room bill at checkout</p>
            <div style="display:flex;gap:10px"><button onclick="confirmSpa()" style="flex:1;padding:12px;background:#4f46e5;color:white;border:none;border-radius:8px;cursor:pointer;font-weight:600">Book Spa</button><button onclick="hideModal()" style="flex:1;padding:12px;background:#f3f4f6;color:#374151;border:1.5px solid #e5e7eb;border-radius:8px;cursor:pointer;font-weight:600">Cancel</button></div>`);
        document.getElementById('modal-ok').style.display='none';
        return;
    }
    if(item.id === 'babysitting') {
        // Show hours picker for babysitting
        showModal('baby','Babysitting Service',`<p style="margin-bottom:16px;color:#64748b">How many hours do you need?</p>
            <div style="margin-bottom:16px">
                <label style="font-size:12px;font-weight:600;color:#64748b;display:block;margin-bottom:6px">Hours ($25/hour)</label>
                <div style="display:flex;align-items:center;gap:12px">
                    <button onclick="changeBabysitHours(-1)" style="width:36px;height:36px;border:1.5px solid #e5e7eb;border-radius:8px;background:white;font-size:18px;cursor:pointer;font-weight:700">−</button>
                    <input type="number" id="babysit-hours" value="2" min="1" max="12" style="width:60px;text-align:center;padding:10px;border:1.5px solid #e5e7eb;border-radius:8px;font-size:18px;font-weight:700">
                    <button onclick="changeBabysitHours(1)" style="width:36px;height:36px;border:1.5px solid #e5e7eb;border-radius:8px;background:white;font-size:18px;cursor:pointer;font-weight:700">+</button>
                </div>
            </div>
            <div style="background:#f8fafc;border:1.5px solid #e5e7eb;border-radius:8px;padding:12px;margin-bottom:16px;display:flex;justify-content:space-between;align-items:center">
                <span style="color:#64748b;font-size:13px">Total:</span>
                <span id="babysit-total" style="font-size:20px;font-weight:700;color:#4f46e5">$50</span>
            </div>
            <p style="font-size:11px;color:#9ca3af;margin-bottom:16px">Charged to room bill at checkout</p>
            <div style="display:flex;gap:10px"><button onclick="confirmBabysitting()" style="flex:1;padding:12px;background:#4f46e5;color:white;border:none;border-radius:8px;cursor:pointer;font-weight:600">Book</button><button onclick="hideModal()" style="flex:1;padding:12px;background:#f3f4f6;color:#374151;border:1.5px solid #e5e7eb;border-radius:8px;cursor:pointer;font-weight:600">Cancel</button></div>`);
        document.getElementById('modal-ok').style.display='none';
        return;
    }
    const found = orderCart.find(c=>c.id===item.id);
    if(found) { found.qty++; } else { orderCart.push({...item, qty:1, note: defaultServiceNote(item.id)}); }
    renderMenu();
    renderCart();
}

const CLEANING_TYPE_META = {
    refresh: { icon: 'spray-can', title: 'Room Cleaning', desc: 'Bathroom, towels, trash' },
};

function formatCleaningRequestModalHtml(res, mode) {
    const meta = CLEANING_TYPE_META[res.cleaning_type] || { icon: 'spray-can', title: 'Room Cleaning', desc: res.areas || '' };
    const feeBlock = res.fee > 0
        ? `<strong class="fee-paid">$${res.fee}</strong><span class="fee-hint">At checkout after Done</span>`
        : `<strong class="fee-free">Free</strong>`;
    const notesBlock = (res.notes || '').trim()
        ? `<div class="cleaning-notes-block"><div class="notes-label">Guest notes</div><div class="notes-text">${escapeHtml(res.notes)}</div></div>`
        : '';
    const timeBlock = (res.preferred_start || res.preferred_end)
        ? `<div class="cleaning-notes-block"><div class="notes-label">Preferred cleaning window</div><div class="notes-text">${escapeHtml(res.preferred_start || 'Any time')} - ${escapeHtml(res.preferred_end || 'Any time')}</div></div>`
        : '';
    const statusBlock = mode === 'updated'
        ? `<div class="cleaning-stat"><span>Status</span><span class="cleaning-status-pill">${escapeHtml(res.state)}</span></div>`
        : `<div class="cleaning-stat"><span>Fee</span>${feeBlock}</div>`;
    const photoBlock = [renderPhotoPreview(res.condition_photo, 'Before photo'), renderPhotoPreview(res.completion_photo, 'After photo')]
        .filter(Boolean)
        .join('');
    return `<div class="cleaning-confirm">
        <div class="cleaning-confirm-grid">
            <div class="cleaning-stat"><span>Request</span><strong>${escapeHtml(res.request_id)}</strong></div>
            <div class="cleaning-stat"><span>Room</span><strong>${escapeHtml(String(res.room_id))}</strong></div>
            ${statusBlock}
        </div>
        <div class="cleaning-service-card">
            <div class="service-icon">${iconHtml(meta.icon, 'service-icon-svg')}</div>
            <div class="service-title">${meta.title}</div>
            <div class="service-desc">${meta.desc}</div>
        </div>
        ${timeBlock}
        ${notesBlock}
        ${photoBlock ? `<div class="photo-grid">${photoBlock}</div>` : ''}
    </div>`;
}

function escapeHtml(str) {
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function renderPhotoPreview(src, label) {
    if (!src) return '';
    return `<div class="photo-preview"><img src="${escapeHtml(src)}" alt="${escapeHtml(label)}"><span>${escapeHtml(label)}</span></div>`;
}

function lookupMenuItemName(id) {
    const key = String(id || '').toLowerCase();
    const special = {
        taxi_airport: 'Airport Transfer',
        taxi_city: 'City Taxi',
        spa_massage_30: 'Massage (30 min)',
        spa_massage_60: 'Massage (60 min)',
        spa_facial: 'Facial Treatment',
        spa_full_body: 'Full Body Spa',
        checkout_request: 'Checkout Request',
        extend_stay_request: 'Stay Extension Request',
        restock_supply: 'Room Supply Restock',
        bath_mat: 'Bath Mat',
        toilet_paper: 'Toilet Paper',
        conditioner: 'Conditioner',
        body_wash: 'Body Wash',
        shower_cap: 'Shower Cap',
    };
    if (special[key]) return special[key];
    for (const cat of Object.values(menuData || {})) {
        const hit = cat.find(i => i.id === key);
        if (hit) return hit.name;
    }
    return key.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function formatOrderPlacedModalHtml(order) {
    const items = order.items || [];
    const rows = items.map(i => {
        const line = Math.round(i.qty * i.price * 100) / 100;
        const priceCls = line > 0 ? '' : ' free';
        const priceTxt = line > 0 ? `$${line.toFixed(2)}` : 'Free';
        return `<div class="order-item-row">
            <span class="order-item-qty">${i.qty}×</span>
            <span class="order-item-name">${escapeHtml(lookupMenuItemName(i.name))}${i.note ? `<small>${escapeHtml(i.note)}</small>` : ''}</span>
            <span class="order-item-price${priceCls}">${priceTxt}</span>
        </div>`;
    }).join('');
    return `<div class="order-confirm">
        <div class="cleaning-confirm-grid">
            <div class="cleaning-stat"><span>Order</span><strong>${escapeHtml(order.order_id)}</strong></div>
            <div class="cleaning-stat"><span>Room</span><strong>${escapeHtml(String(order.room_id))}</strong></div>
            <div class="cleaning-stat"><span>Department</span><strong>${escapeHtml(orderRouteLabel(order.route))}</strong></div>
        </div>
        <div class="order-items-block">
            <div class="notes-label">Order summary</div>
            ${rows || '<div style="color:var(--text-muted);font-size:13px">No items</div>'}
        </div>
        <div class="order-total-bar">
            <span>Total charged to room</span>
            <strong>$${order.total}</strong>
        </div>
    </div>`;
}

function formatOrdersPlacedModalHtml(orders) {
    if (!Array.isArray(orders) || orders.length === 0) return '';
    if (orders.length === 1) return formatOrderPlacedModalHtml(orders[0]);
    const cards = orders.map(order => `<div style="border:1.5px solid var(--border);border-radius:10px;padding:12px;margin-bottom:10px">
        <div class="detail-row"><span>Order</span><strong>${escapeHtml(order.order_id)}</strong></div>
        <div class="detail-row"><span>Department</span><strong>${escapeHtml(orderRouteLabel(order.route))}</strong></div>
        <div class="detail-row"><span>Total</span><strong>$${order.total}</strong></div>
        <div style="font-size:12px;color:var(--text-secondary);margin-top:6px">${escapeHtml(orderItemsSummary(order) || 'No items')}</div>
    </div>`).join('');
    return `<p class="section-note">Mixed services were split and sent to the correct hotel teams.</p>${cards}`;
}

function formatOrderUpdatedModalHtml(order) {
    return `<div class="order-confirm">
        <div class="cleaning-confirm-grid">
            <div class="cleaning-stat"><span>Order</span><strong>${escapeHtml(order.order_id)}</strong></div>
            <div class="cleaning-stat"><span>Room</span><strong>${escapeHtml(String(order.room_id))}</strong></div>
            <div class="cleaning-stat"><span>Department</span><strong>${escapeHtml(orderRouteLabel(order.route))}</strong></div>
        </div>
        <div class="cleaning-stat" style="margin-bottom:10px"><span>Status</span><span class="cleaning-status-pill">${escapeHtml(order.state)}</span></div>
        <div class="order-total-bar" style="background:#f8fafc;border-color:var(--border)">
            <span>Order total</span>
            <strong style="color:var(--primary)">$${order.total}</strong>
        </div>
    </div>`;
}

function selectCleaningOption(type) {
    const hidden = document.getElementById('cleaning-selected');
    if (hidden) hidden.value = 'refresh';
}

function selectCleaningServiceOption(type) {
    type = 'refresh';
    const hidden = document.getElementById('cleaning-service-selected');
    if (hidden) hidden.value = 'refresh';
    document.querySelectorAll('.cleaning-type-card').forEach(card => {
        const on = card.dataset.cleaningType === type;
        card.classList.toggle('active', on);
        card.style.borderColor = on ? '#4f46e5' : '#e5e7eb';
        card.style.background = on ? '#eef2ff' : 'white';
        card.style.boxShadow = on ? '0 0 0 2px rgba(79,70,229,0.08)' : 'none';
    });
}

function selectTaxiOption(type) {
    document.getElementById('taxi-selected').value = type;
    var airOpt = document.getElementById('taxi-opt-airport');
    var cityOpt = document.getElementById('taxi-opt-city');
    var label = document.getElementById('taxi-destination-label');
    var destination = document.getElementById('taxi-destination-input');
    var distanceRow = document.getElementById('taxi-distance-row');
    if(airOpt) airOpt.style.borderColor = type==='airport' ? '#4f46e5' : '#e5e7eb';
    if(cityOpt) cityOpt.style.borderColor = type==='city' ? '#4f46e5' : '#e5e7eb';
    if(airOpt) airOpt.style.background = type==='airport' ? '#eef2ff' : 'white';
    if(cityOpt) cityOpt.style.background = type==='city' ? '#eef2ff' : 'white';
    if(label) label.textContent = type === 'airport' ? 'Airport details' : 'Destination address';
    if(destination) destination.placeholder = type === 'airport' ? 'Terminal / flight number (optional)' : 'City address or destination';
    if(distanceRow) distanceRow.style.display = type === 'city' ? 'block' : 'none';
    updateTaxiFarePreview();
}

function calculateCityTaxiFare(km) {
    const distance = Number(km);
    if (!Number.isFinite(distance) || distance <= 0) return 0;
    return Math.round(Math.max(8, 5 + distance * 2) * 100) / 100;
}

function updateTaxiFarePreview() {
    const selected = document.getElementById('taxi-selected')?.value || 'airport';
    const preview = document.getElementById('taxi-fare-preview');
    if (!preview) return;
    const fare = selected === 'airport'
        ? 40
        : calculateCityTaxiFare(document.getElementById('taxi-distance-km')?.value);
    const label = selected === 'airport'
        ? 'Fixed airport fare'
        : 'Estimated city fare';
    preview.innerHTML = `<span style="color:#64748b;font-size:13px">${label}</span><strong style="color:#4f46e5;font-size:18px">${fare ? '$' + fare.toFixed(2) : 'Enter km'}</strong>`;
}

function confirmTaxi() {
    var selected = document.getElementById('taxi-selected').value;
    var pickup = (document.getElementById('taxi-pickup-time')?.value || '').trim();
    var destination = (document.getElementById('taxi-destination-input')?.value || '').trim();
    var distanceKm = parseFloat(document.getElementById('taxi-distance-km')?.value || '0');
    var notes = (document.getElementById('taxi-notes-input')?.value || '').trim();
    var passengers = parseInt(document.getElementById('taxi-passengers')?.value || '1', 10);
    if (!pickup) return showToast('Select pickup time', true);
    if (!passengers || passengers < 1) passengers = 1;
    if (selected === 'city' && !destination) return showToast('Enter destination address', true);
    if (selected === 'city' && (!distanceKm || distanceKm <= 0)) return showToast('Enter distance in km', true);
    var fare = selected === 'airport' ? 40 : calculateCityTaxiFare(distanceKm);
    var pickupText = new Date(pickup).toLocaleString('en-US', { month:'short', day:'numeric', hour:'numeric', minute:'2-digit', hour12:true });
    var detailParts = [];
    detailParts.push('Pickup at hotel lobby: ' + pickupText);
    detailParts.push(passengers + ' passenger' + (passengers === 1 ? '' : 's'));
    if (selected === 'city') detailParts.push(distanceKm + ' km');
    detailParts.push('Quote: $' + fare.toFixed(2));
    if (destination) detailParts.push(selected === 'airport' ? 'Airport details: ' + destination : 'Destination: ' + destination);
    if (notes) detailParts.push('Note: ' + notes);
    var note = detailParts.join(' · ');
    hideModal();
    orderCart = orderCart.filter(c=>!String(c.id).startsWith('taxi'));
    if(selected === 'airport') {
        orderCart.push({id:'taxi_airport', icon:'car-taxi-front', name:'Airport Transfer', price:40, qty:1, note});
    } else {
        orderCart.push({id:'taxi_city', icon:'car-taxi-front', name:'City Taxi', price:fare, qty:1, note, quotedPrice:fare});
    }
    renderMenu();
    renderCart();
}

function changeBabysitHours(delta) {
    var input = document.getElementById('babysit-hours');
    if(!input) return;
    var val = parseInt(input.value) + delta;
    if(val < 1) val = 1;
    if(val > 12) val = 12;
    input.value = val;
    document.getElementById('babysit-total').textContent = '$' + (val * 25);
}

function confirmBabysitting() {
    var input = document.getElementById('babysit-hours');
    var hours = input ? parseInt(input.value) : 2;
    if(hours < 1) hours = 1;
    hideModal();
    orderCart = orderCart.filter(c=>c.id!=='babysitting');
    orderCart.push({id:'babysitting', icon:'baby', name:'Babysitting (' + hours + 'h)', price:25, qty:hours, note:'Guest Services will confirm and send approved babysitting staff to the room.'});
    renderMenu();
    renderCart();
}

async function confirmGuestMaintenance() {
    const desc = (document.getElementById('guest-maint-desc')?.value || '').trim();
    const urgency = document.getElementById('guest-maint-urgency')?.value || 'Normal';
    if (!desc) return showToast('Describe the maintenance issue', true);
    const photo = await fileToDataUrl('guest-maint-photo');
    const res = await apiPost('/api/report', {
        room_id: parseInt(currentUser.room_id, 10),
        urgency,
        description: desc,
        report_photo: photo,
    });
    if (res) {
        hideModal();
        showModal('wrench', 'Maintenance Sent', `<div class="maintenance-sent-card">
            <div class="maintenance-sent-top">
                <span class="maintenance-route-chip">${escapeHtml(res.issue_type || 'General')}</span>
                <strong>${escapeHtml(res.issue_id)}</strong>
            </div>
            <div class="maintenance-sent-grid">
                <div><span>Room</span><strong>${escapeHtml(res.room_id)}</strong></div>
                <div><span>Assigned technician</span><strong>${escapeHtml(res.assigned_to || 'Pending')}</strong></div>
                <div><span>Specialty</span><strong>${escapeHtml(res.assigned_specialty || res.issue_type || 'General')}</strong></div>
                <div><span>Status</span><strong>Notified</strong></div>
            </div>
            <p>Maintenance received the issue and routed it by the problem description.</p>
        </div>`);
    }
}

function selectSpaOption(el, id, price) {
    document.querySelectorAll('.spa-opt').forEach(function(opt){
        opt.style.borderColor='#e5e7eb'; opt.style.background='white';
    });
    el.style.borderColor='#4f46e5'; el.style.background='#eef2ff';
    document.getElementById('spa-selected').value = id;
    document.getElementById('spa-price').value = price;
    var label = el.querySelector('strong').textContent.trim();
    document.getElementById('spa-label').value = label;
}

function confirmSpa() {
    var id = document.getElementById('spa-selected').value;
    var price = parseFloat(document.getElementById('spa-price').value);
    var label = document.getElementById('spa-label').value;
    hideModal();
    orderCart = orderCart.filter(c=>!String(c.id).startsWith('spa'));
    const backendId = id.startsWith('spa_') ? id : 'spa_' + id;
    orderCart.push({id:backendId, icon:'sparkles', name:label, price:price, qty:1, note:'Spa reception will confirm the appointment time with the guest.'});
    renderMenu();
    renderCart();
}

function confirmWakeUp() {
    var timeInput = document.getElementById('wakeup-time-input');
    var dateInput = document.getElementById('wakeup-date-input');
    var time = timeInput ? timeInput.value : '07:00';
    var date = dateInput ? dateInput.value : '';
    var timeLabel = timeInput ? timeInput.options[timeInput.selectedIndex].text : time;
    var dateLabel = date ? new Date(date+'T00:00').toLocaleDateString('en-US',{month:'short',day:'numeric'}) : '';
    hideModal();
    var existing = orderCart.find(c=>c.id==='wake_up');
    if(existing) {
        existing.wakeTime = time;
        existing.wakeDate = date;
        existing.name = 'Wake-up Call (' + dateLabel + ' ' + timeLabel + ')';
        existing.note = 'Front Desk will call the room at the scheduled time.';
    } else {
        orderCart.push({id:'wake_up', icon:'alarm-clock', name:'Wake-up Call (' + dateLabel + ' ' + timeLabel + ')', price:0, qty:1, wakeTime:time, wakeDate:date, note:'Front Desk will call the room at the scheduled time.'});
    }
    renderMenu();
    renderCart();
}

function removeFromCart(id) {
    orderCart = orderCart.filter(c=>c.id!==id);
    renderMenu();
    renderCart();
}

function renderCart() {
    const el = document.getElementById('selected-items');
    if(!el) return;
    el.innerHTML = orderCart.length===0?'<span style="font-size:12px;color:var(--text-muted)">Tap items above to add</span>':'';
    orderCart.forEach(item => {
        const tag = document.createElement('span');
        tag.className = 'selected-tag';
        const noteTitle = item.note ? ` title="${escapeHtml(item.note)}"` : '';
        tag.innerHTML = `<span${noteTitle}>${iconHtml(item.icon, 'selected-tag-icon')} ${escapeHtml(item.name)} ×${item.qty}</span> <button onclick="removeFromCart('${item.id}')">✕</button>`;
        el.appendChild(tag);
    });
    refreshUiIcons();
}

// Init menu on load
setTimeout(() => {
    renderMenu();
    document.querySelectorAll('.cat-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            currentCategory = btn.dataset.cat;
            document.querySelectorAll('.cat-btn').forEach(b=>b.classList.remove('active'));
            btn.classList.add('active');
            renderMenu();
        });
    });
    document.getElementById('order-room-search')?.addEventListener('input', renderOrderRoomOptions);
    document.getElementById('order-room-search-btn')?.addEventListener('click', applyOrderRoomSearch);
    document.getElementById('order-room-search')?.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
            e.preventDefault();
            applyOrderRoomSearch();
        }
    });
    document.getElementById('order-room-select')?.addEventListener('change', () => setOrderRoomStatus(0, ''));
    document.getElementById('cleaning-room-search')?.addEventListener('input', renderCleaningRoomOptions);
    document.getElementById('cleaning-room-search-btn')?.addEventListener('click', applyCleaningRoomSearch);
    document.getElementById('cleaning-room-search')?.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
            e.preventDefault();
            applyCleaningRoomSearch();
        }
    });
    document.getElementById('cleaning-service-room-select')?.addEventListener('change', () => setCleaningRoomStatus(0, ''));
    document.getElementById('cleaning-advance-select')?.addEventListener('change', () => {
        resetFileInput('cleaning-advance-photo');
        updateCleaningAdvancePhotoLabel();
    });
    document.querySelectorAll('.cleaning-type-card').forEach(card => {
        card.addEventListener('click', () => selectCleaningServiceOption(card.dataset.cleaningType));
    });
}, 500);

document.getElementById('form-order').addEventListener('submit', async e => {
    e.preventDefault();
    const rs=document.getElementById('order-room-select');
    const roomId = currentUser.role === 'guest' && currentUser.room_id ? parseInt(currentUser.room_id, 10) : parseInt(rs.value, 10);
    if(!roomId)return showToast('No linked room for this guest',true);
    if(orderCart.length===0)return showToast('Select at least one item',true);
    const grouped = {};
    orderCart.forEach(item => {
        const route = routeForItemId(item.id);
        if (!grouped[route]) grouped[route] = [];
        grouped[route].push(item);
    });
    const created = [];
    for (const groupItems of Object.values(grouped)) {
        const items = groupItems.map(c=>({name:c.id, qty:c.qty, note:c.note || undefined, quoted_price:c.quotedPrice}));
        const res = await apiPost('/api/order',{
            room_id: roomId,
            items,
            actor: currentUser.role_label || currentUser.display_name || 'Guest',
            actor_role: currentUser.role,
            guest_room_id: currentUser.room_id,
            guest_id: currentUser.guest_id,
        });
        if (!res) return;
        created.push(res);
        if (lastState) {
            if (!lastState.orders) lastState.orders = {};
            lastState.orders[res.order_id] = res;
        }
    }
    if(created.length){
        if (lastState) render(lastState);
        showModal('utensils', created.length === 1 ? 'Order Placed' : 'Requests Routed', formatOrdersPlacedModalHtml(created));
        orderCart=[];renderMenu();renderCart();
    }
});

function renderServiceQueue(state) {
    const ordersEl = document.getElementById('order-queue-list');
    const cleaningEl = document.getElementById('cleaning-queue-list');
    if (!ordersEl || !cleaningEl) return;
    const allOrders = Object.values(state.orders || {});
    const orders = currentUser.role === 'room_service'
        ? allOrders.filter(o => !isKitchenOrder(o) && !isFrontDeskOrder(o))
        : allOrders;
    const cleans = Object.values(state.cleaning_requests || {});
    const orderCount = document.getElementById('order-queue-count');
    const cleaningCount = document.getElementById('cleaning-queue-count');
    const cleaningAdvanceForm = document.getElementById('form-cleaning-advance');
    if (orderCount) orderCount.textContent = orders.length;
    if (cleaningCount) cleaningCount.textContent = cleans.length;
    if (cleaningAdvanceForm) cleaningAdvanceForm.style.display = cleans.length ? '' : 'none';
    ordersEl.innerHTML = orders.length ? '' : '<div class="empty-state">No active room orders</div>';
    cleaningEl.innerHTML = cleans.length ? '' : '<div class="empty-state">No active cleaning requests</div>';
    orders.forEach(o => {
        const d = document.createElement('div');
        d.className = 'service-card order-card';
        const items = (o.items || []).map(i => `${i.qty}× ${lookupMenuItemName(i.name)}`).join(', ');
        const notes = (o.items || []).filter(i => i.note).map(i => escapeHtml(i.note)).join('<br>');
        const attendantAction = currentUser.role === 'room_service' && !isKitchenOrder(o) && !isFrontDeskOrder(o) && o.state !== 'Delivered'
            ? `<button type="button" class="btn ${o.state === 'Received' ? 'btn-warning' : 'btn-success'} btn-full queue-action-btn" onclick="advanceOrder('${escapeHtml(o.order_id)}')">${o.state === 'Received' ? 'Start Handling' : 'Mark Complete'}</button>`
            : '';
        d.innerHTML = `<div class="service-card-top">
            <strong>${o.order_id}</strong>
            <span class="status-pill order-status">${escapeHtml(o.state)}</span>
        </div>
        <div class="service-card-meta">Room ${o.room_id} · $${o.total}</div>
        <div class="service-card-meta">Department: ${escapeHtml(orderRouteLabel(o.route))}</div>
        <div class="service-card-meta">Responsible: ${escapeHtml(o.last_action_by || orderRouteLabel(o.route))}</div>
        <div class="service-card-detail">${escapeHtml(items || 'No items')}</div>
        ${notes ? `<div class="service-card-detail note">${notes}</div>` : ''}
        ${attendantAction}`;
        ordersEl.appendChild(d);
    });
    renderKitchenQueue(state);
    renderDeliveryQueue(state);
    cleans.forEach(c => {
        const meta = CLEANING_TYPE_META[c.cleaning_type] || { title: 'Cleaning' };
        const d = document.createElement('div');
        d.className = 'service-card cleaning-card';
        const feeTag = c.fee > 0 ? ` · $${c.fee}` : ' · Free';
        const timeLine = (c.preferred_start || c.preferred_end)
            ? `<div class="service-card-meta">Preferred: ${escapeHtml(c.preferred_start || 'Any time')} - ${escapeHtml(c.preferred_end || 'Any time')}</div>`
            : '';
        const photoLine = c.condition_photo ? `<div class="service-card-meta">Guest photo</div><div class="photo-grid service-photo-grid">${renderPhotoPreview(c.condition_photo, 'Guest room photo')}</div>` : '';
        const notesLine = c.notes ? `<div class="service-card-detail note">"${escapeHtml(c.notes)}"</div>` : '';
        d.innerHTML = `<div class="service-card-top">
            <strong>${c.request_id}</strong>
            <span class="status-pill cleaning-status">${escapeHtml(cleaningDisplayState(c.state))}</span>
        </div>
        <div class="service-card-meta">Room ${c.room_id} · ${escapeHtml(meta.title)}${feeTag}</div>
        ${timeLine}
        ${photoLine}
        ${notesLine}`;
        cleaningEl.appendChild(d);
    });
}

function cleaningDisplayState(state) {
    return state === 'Completed' ? 'Done' : state;
}

function orderItemsSummary(order) {
    return (order.items || []).map(i => `${i.qty}× ${lookupMenuItemName(i.name)}`).join(', ');
}

function orderNotesHtml(order) {
    const notes = (order.items || []).filter(i => i.note).map(i => escapeHtml(i.note)).join('<br>');
    return notes ? `<div class="service-card-detail note">${notes}</div>` : '';
}

function orderActionLabel(state) {
    if (state === 'Received') return 'Start Preparing';
    if (state === 'Preparing') return 'Mark Ready';
    if (state === 'Ready for pickup') return 'Accept & Pick Up';
    if (state === 'Out for delivery') return 'Mark Delivered';
    return 'Update Order';
}

function renderActionableOrder(order, actionClass, canAct = true) {
    return `<div class="service-card-top">
        <strong>${escapeHtml(order.order_id)}</strong>
        <span class="status-pill order-status">${escapeHtml(order.state)}</span>
    </div>
    <div class="service-card-meta">Room ${order.room_id} · $${order.total}</div>
    <div class="service-card-meta">Department: ${escapeHtml(orderRouteLabel(order.route))}</div>
    <div class="service-card-meta">Responsible: ${escapeHtml(order.last_action_by || 'Room Service')}</div>
    <div class="service-card-detail">${escapeHtml(orderItemsSummary(order) || 'No items')}</div>
    ${orderNotesHtml(order)}
    ${canAct ? `<button type="button" class="btn ${actionClass} btn-full queue-action-btn" onclick="advanceOrder('${escapeHtml(order.order_id)}')">${orderActionLabel(order.state)}</button>` : ''}`;
}

function renderKitchenQueue(state) {
    const list = document.getElementById('kitchen-order-list');
    const count = document.getElementById('kitchen-order-count');
    const alert = document.getElementById('kitchen-alert');
    if (!list) return;
    const kitchenOrders = Object.values(state.orders || {})
        .filter(o => isKitchenOrder(o) && (o.state === 'Received' || o.state === 'Preparing'))
        .sort((a, b) => new Date(a.created_at || 0) - new Date(b.created_at || 0));
    if (count) count.textContent = kitchenOrders.length;
    if (alert) {
        const newOrders = kitchenOrders.filter(o => o.state === 'Received').length;
        alert.classList.toggle('hidden', newOrders === 0);
        alert.innerHTML = newOrders ? `<strong>${newOrders} new order${newOrders === 1 ? '' : 's'}</strong> waiting for kitchen preparation.` : '';
    }
    list.innerHTML = kitchenOrders.length ? '' : '<div class="empty-state">No kitchen orders waiting</div>';
    kitchenOrders.forEach(order => {
        const card = document.createElement('div');
        card.className = 'service-card order-card kitchen-card';
        card.innerHTML = renderActionableOrder(order, order.state === 'Received' ? 'btn-warning' : 'btn-success', currentUser.role === 'kitchen');
        list.appendChild(card);
    });
}

function renderDeliveryQueue(state) {
    const list = document.getElementById('delivery-order-list');
    const count = document.getElementById('delivery-order-count');
    const alert = document.getElementById('delivery-alert');
    if (!list) return;
    const deliveryOrders = Object.values(state.orders || {})
        .filter(o => isKitchenOrder(o) && (o.state === 'Ready for pickup' || o.state === 'Out for delivery'))
        .sort((a, b) => new Date(a.created_at || 0) - new Date(b.created_at || 0));
    if (count) count.textContent = deliveryOrders.length;
    if (alert) {
        const readyOrders = deliveryOrders.filter(o => o.state === 'Ready for pickup').length;
        alert.classList.toggle('hidden', readyOrders === 0);
        alert.innerHTML = readyOrders ? `<strong>${readyOrders} pickup${readyOrders === 1 ? '' : 's'}</strong> ready at the kitchen.` : '';
    }
    list.innerHTML = deliveryOrders.length ? '' : '<div class="empty-state">No orders ready for delivery</div>';
    deliveryOrders.forEach(order => {
        const card = document.createElement('div');
        card.className = 'service-card order-card delivery-card';
        card.innerHTML = renderActionableOrder(order, order.state === 'Ready for pickup' ? 'btn-warning' : 'btn-success', currentUser.role === 'courier');
        list.appendChild(card);
    });
}

async function advanceOrder(orderId) {
    if (!orderId) return showToast('No room order selected', true);
    const res = await apiPost('/api/advance', {
        order_id: orderId,
        actor: currentUser.role_label || currentUser.display_name || 'Operations',
        actor_role: currentUser.role,
    });
    if (!res) return;
    if (!lastState.orders) lastState.orders = {};
    if (res.state === 'Delivered') delete lastState.orders[res.order_id];
    else lastState.orders[res.order_id] = res;
    render(lastState);
    showModal('package', 'Order Updated', formatOrderUpdatedModalHtml(res));
}

document.getElementById('form-cleaning-advance')?.addEventListener('submit', async e => {
    e.preventDefault();
    const data = getFormData(e.target);
    if (!data.request_id) return showToast('No cleaning request selected', true);
    const req = getSelectedCleaningRequest();
    const needsAfterPhoto = req && req.state === 'In Progress';
    const photo = await requiredImageDataUrl(
        'cleaning-advance-photo',
        needsAfterPhoto ? 'After cleaning photo is required' : 'Before cleaning photo is required'
    );
    if (!photo) return;
    const payload = { request_id: data.request_id };
    if (needsAfterPhoto) payload.completion_photo = photo;
    else payload.before_photo = photo;
    const res = await apiPost('/api/cleaning-request/advance', payload);
    if (res) {
        if (!lastState.cleaning_requests) lastState.cleaning_requests = {};
        if (res.state === 'Completed') {
            rememberCleaningArchive(res);
            delete lastState.cleaning_requests[res.request_id];
        } else {
            lastState.cleaning_requests[res.request_id] = res;
        }
        render(lastState);
        resetFileInput('cleaning-advance-photo');
        showModal('spray-can', 'Cleaning Updated', formatCleaningRequestModalHtml(res, 'updated'));
    }
});

document.getElementById('form-hk-restock')?.addEventListener('submit', async e => {
    e.preventDefault();
    const data = getFormData(e.target);
    if (!data.room_id) return showToast('Select a room for restock', true);
    const supplies = selectedSupplyItems();
    if (!supplies.length) return showToast('Select at least one missing supply', true);
    const supplySummary = supplies.map(item => `${item.name} × ${item.qty}`).join(', ');
    data.photo = await fileToDataUrl('hk-restock-photo');
    const res = await apiPost('/api/housekeeping/restock', {
        room_id: parseInt(data.room_id, 10),
        items: supplies.map(item => ({ id: item.id, qty: item.qty })),
        notes: data.notes || undefined,
        photo: data.photo || undefined,
    });
    if (!res) return;
    if (!lastState.orders) lastState.orders = {};
    lastState.orders[res.order_id] = res;
    hkRestockArchive.push({
        order_id: res.order_id,
        room_id: data.room_id,
        item: supplySummary,
        qty: supplies.reduce((sum, item) => sum + item.qty, 0),
        items: supplies,
        notes: data.notes || '',
        status: res.state || 'Sent',
        created_at: new Date().toISOString(),
    });
    saveHousekeepingToolArchives();
    resetFileInput('hk-restock-photo');
    e.target.reset();
    resetSupplyPicker();
    render(lastState);
    showModal('package', 'Restock Requested', `<div class="restock-success">
        <div class="restock-success-hero">
            <span class="restock-success-badge">Guest Services notified</span>
            <strong>${escapeHtml(res.order_id)}</strong>
            <p>Room supply restock request was sent for delivery.</p>
        </div>
        <div class="restock-success-grid">
            <div><span>Room</span><strong>${escapeHtml(data.room_id)}</strong></div>
            <div><span>Total items</span><strong>${escapeHtml(String(supplies.reduce((sum, item) => sum + item.qty, 0)))}</strong></div>
        </div>
        <div class="restock-success-list">
            <span>Supplies</span>
            <p>${escapeHtml(supplySummary)}</p>
        </div>
    </div>`);
});

document.getElementById('form-lost-found')?.addEventListener('submit', async e => {
    e.preventDefault();
    const data = getFormData(e.target);
    const roomId = data.room_id || '';
    const location = data.location || '';
    if (!location) return showToast('Select where the item was found', true);
    const photo = await fileToDataUrl('lost-found-photo');
    const res = await apiPost('/api/lost-found', {
        room_id: roomId || undefined,
        location,
        location_detail: data.location_detail || '',
        description: data.description || 'Item found',
        photo: photo || undefined,
    });
    if (!res) return;
    if (!lastState.lost_found) lastState.lost_found = {};
    lastState.lost_found[res.item_id] = res;
    hkLostArchive.push({
        item_id: res.item_id,
        room_id: roomId,
        location,
        location_label: res.location_label,
        location_detail: data.location_detail || '',
        description: data.description || 'Item found',
        status: res.status || 'Reported',
        created_at: new Date().toISOString(),
    });
    saveHousekeepingToolArchives();
    resetFileInput('lost-found-photo');
    e.target.reset();
    render(lastState);
    const placeParts = [];
    if (res.location_label) placeParts.push(res.location_label);
    if (res.room_id) placeParts.push(`Room ${res.room_id}`);
    if (res.location_detail) placeParts.push(res.location_detail);
    const foundPlace = placeParts.length ? placeParts.join(' · ') : 'Hotel area';
    const photoHtml = res.photo
        ? `<div class="lost-found-success-photo"><img src="${res.photo}" alt="Lost item photo"></div>`
        : `<div class="lost-found-success-photo empty">No photo attached</div>`;
    showModal('luggage', 'Sent to Reception', `<div class="lost-found-success">
        <div class="lost-found-success-hero">
            <span class="lost-found-success-status">Reception notified</span>
            <strong>${escapeHtml(res.item_id)}</strong>
            <p>Lost & Found record has been sent to the front desk for guest follow-up.</p>
        </div>
        <div class="lost-found-success-grid">
            <div><span>Found at</span><strong>${escapeHtml(foundPlace)}</strong></div>
            <div><span>Status</span><strong>${escapeHtml(res.status || 'Reception follow-up')}</strong></div>
        </div>
        <div class="lost-found-success-desc">
            <span>Item description</span>
            <p>${escapeHtml(res.description || 'Item found')}</p>
        </div>
        ${photoHtml}
    </div>`);
});

document.getElementById('form-cleaning-request')?.addEventListener('submit', async e => {
    e.preventDefault();
    const data = getFormData(e.target);
    if (!data.room_id) return showToast('No occupied rooms — check in a guest first', true);
    data.condition_photo = await fileToDataUrl('cleaning-service-photo');
    const res = await apiPost('/api/cleaning-request', {
        room_id: parseInt(data.room_id, 10),
        cleaning_type: data.cleaning_type || 'refresh',
        notes: data.notes || undefined,
        preferred_start: data.preferred_start || undefined,
        preferred_end: data.preferred_end || undefined,
        condition_photo: data.condition_photo || undefined,
    });
    if (res) {
        if (!lastState.cleaning_requests) lastState.cleaning_requests = {};
        lastState.cleaning_requests[res.request_id] = res;
        e.target.reset();
        resetFileInput('cleaning-service-photo');
        selectCleaningServiceOption('refresh');
        render(lastState);
        showModal('spray-can', 'Cleaning Requested', formatCleaningRequestModalHtml(res, 'requested'));
    }
});

async function confirmRoomCleaning() {
    const rs = document.getElementById('cleaning-room-modal-select');
    const typeEl = document.getElementById('cleaning-selected');
    const notesEl = document.getElementById('cleaning-notes-input');
    const startEl = document.getElementById('cleaning-start-time');
    const endEl = document.getElementById('cleaning-end-time');
    if (!rs || !rs.value) return showToast('Select a room', true);
    const type = (typeEl && typeEl.value) || 'refresh';
    const notes = (notesEl && notesEl.value || '').trim();
    const conditionPhoto = await fileToDataUrl('cleaning-guest-photo');
    const res = await apiPost('/api/cleaning-request', {
        room_id: parseInt(rs.value, 10),
        cleaning_type: type,
        notes: notes || undefined,
        preferred_start: startEl && startEl.value ? startEl.value : undefined,
        preferred_end: endEl && endEl.value ? endEl.value : undefined,
        condition_photo: conditionPhoto || undefined,
    });
    if (res) {
        hideModal();
        if (!lastState.cleaning_requests) lastState.cleaning_requests = {};
        lastState.cleaning_requests[res.request_id] = res;
        render(lastState);
        showModal('spray-can', 'Cleaning Requested', formatCleaningRequestModalHtml(res, 'requested'));
    }
}

async function renderHousekeepingQueue(state) {
    const el = document.getElementById('hk-tasks-list');
    const nri = document.getElementById('next-room-info');
    if (!el) return;

    let tasks = [];
    try {
        const r = await fetch('/api/housekeeping/tasks', { headers: authHeaders() });
        tasks = r.ok ? await r.json() : [];
    } catch (_) {
        el.innerHTML = '<div class="empty-state">Could not load queue</div>';
        return;
    }

    const roomState = state.rooms || {};
    const activeRooms = new Set(
        Object.values(roomState)
            .filter(r => r.status === 'Dirty' || r.status === 'Cleaning In Progress')
            .map(r => String(r.room_id))
    );
    const seenRooms = new Set();
    tasks = tasks
        .filter(t => activeRooms.has(String(t.room_id)))
        .sort((a, b) => a.room_id - b.room_id)
        .filter(t => {
            const rid = String(t.room_id);
            if (seenRooms.has(rid)) return false;
            seenRooms.add(rid);
            return true;
        });

    if (tasks.length === 0) {
        el.innerHTML = '<div class="empty-state">No checkout cleaning — waiting for guest departures</div>';
        if (nri) nri.textContent = 'All rooms are clean!';
        return;
    }

    el.innerHTML = '';
    tasks.forEach((t, i) => {
        const room = state.rooms && state.rooms[t.room_id];
        const boardStatus = room ? room.status : '—';
        const rtype = room ? room.room_type : '';
        const border = boardStatus === 'Cleaning In Progress' ? 'var(--warning)' : 'var(--orange)';
        const d = document.createElement('div');
        d.className = 'history-item';
        d.style.borderLeftColor = border;
        d.innerHTML = `<div><strong>${i + 1}. Room ${t.room_id}</strong>${rtype ? ` (${rtype})` : ''} · <em>${boardStatus}</em><div style="font-size:12px;color:var(--text-secondary);margin-top:4px">${t.task_id} · Checkout · ${t.status}${t.assigned_staff ? ' → ' + t.assigned_staff : ''}</div></div>`;
        el.appendChild(d);
    });

    if (nri) {
        const rooms = Object.values(state.rooms || {});
        const cleaning = rooms.find(r => r.status === 'Cleaning In Progress');
        const dirty = rooms.find(r => r.status === 'Dirty');
        if (cleaning) nri.innerHTML = `<strong>Currently cleaning:</strong> Room ${cleaning.room_id}`;
        else if (dirty) nri.innerHTML = `<strong>Next to clean:</strong> Room ${dirty.room_id}`;
        else nri.innerHTML = 'Update room status with buttons →';
    }
}

// Housekeeping
document.getElementById('btn-start-cleaning').addEventListener('click', async () => {
    const rooms = Object.values(lastState.rooms||{}).filter(r => r.status === 'Dirty').sort((a,b) => a.room_id - b.room_id);
    if (rooms.length === 0) return showToast('No dirty rooms in queue', true);
    const beforePhoto = await requiredImageDataUrl('hk-before-photo', 'Before cleaning photo is required');
    if (!beforePhoto) return;
    const res = await apiPost('/api/start-cleaning', { room_id: rooms[0].room_id, staff_name: currentUser.display_name || 'Housekeeping', before_photo: beforePhoto });
    if (res) {
        resetFileInput('hk-before-photo');
        showModal('spray-can', 'Cleaning Started', `<p>Room <strong>${res.room_id}</strong> is now being cleaned.</p><p class="section-note">Before photo uploaded.</p>`);
    }
});
document.getElementById('btn-finish-cleaning').addEventListener('click', async () => {
    const rooms = Object.values(lastState.rooms||{}).filter(r => r.status === 'Cleaning In Progress').sort((a,b) => a.room_id - b.room_id);
    if (rooms.length === 0) return showToast('No rooms being cleaned', true);
    const afterPhoto = await requiredImageDataUrl('hk-after-photo', 'After cleaning photo is required');
    if (!afterPhoto) return;
    const res = await apiPost('/api/finish-cleaning', { room_id: rooms[0].room_id, after_photo: afterPhoto });
    if (res) {
        resetFileInput('hk-after-photo');
        showModal('sparkles', 'Room Clean', `<p>Room <strong>${res.room_id}</strong> is clean and available.</p><p class="section-note">After photo uploaded.</p>`);
    }
});

// Maintenance
document.getElementById('form-report').addEventListener('submit', async e => {
    e.preventDefault(); const data=getFormData(e.target); data.room_id=parseInt(data.room_id);
    data.report_photo = await fileToDataUrl('maintenance-report-photo');
    const res = await apiPost('/api/report',data);
    if(res){resetFileInput('maintenance-report-photo');showModal('triangle-alert','Issue Reported',`<div class="detail-row"><span>Issue</span><strong>${res.issue_id}</strong></div><div class="detail-row"><span>Type</span><strong>${escapeHtml(res.issue_type || data.issue_type || 'General')}</strong></div><div class="detail-row"><span>Room</span><strong>${res.room_id}</strong></div><div class="detail-row"><span>Urgency</span><strong>${res.urgency}</strong></div><div class="detail-row"><span>Assigned</span><strong>${res.assigned_to||'Pending'}${res.assigned_specialty ? ' · ' + escapeHtml(res.assigned_specialty) : ''}</strong></div>${res.report_photo ? '<p class="section-note">Issue photo uploaded.</p>' : ''}`);e.target.querySelector('[name="description"]').value='';}
});
document.getElementById('form-resolve').addEventListener('submit', async e => {
    e.preventDefault(); const data=getFormData(e.target); if(!data.issue_id)return showToast('No issues',true);
    data.resolved_photo = await fileToDataUrl('maintenance-resolved-photo');
    const res = await apiPost('/api/resolve',data);
    if(res) { resetFileInput('maintenance-resolved-photo'); showModal('circle-check','Resolved',`<p>Issue <strong>${res.issue_id}</strong> resolved.</p>${res.resolved_photo ? '<p class="section-note">Resolved photo uploaded.</p>' : ''}`); }
});

// Logout
document.getElementById('btn-logout').addEventListener('click', async ()=>{
    try { await fetch('/api/logout', {method:'POST', headers: authHeaders()}); } catch (_) {}
    sessionStorage.removeItem('hotelOS_token');
    sessionStorage.removeItem('hotelOS_user');
    localStorage.removeItem('hotelOS_token');
    localStorage.removeItem('hotelOS_user');
    window.location.href='/';
});

// Hamburger menu (mobile)
const hamburgerBtn = document.getElementById('hamburger-btn');
const sidebar = document.querySelector('.sidebar');
const sidebarOverlay = document.getElementById('sidebar-overlay');
if (hamburgerBtn) {
    hamburgerBtn.addEventListener('click', () => { sidebar.classList.toggle('open'); sidebarOverlay.classList.toggle('show'); });
    sidebarOverlay.addEventListener('click', () => { sidebar.classList.remove('open'); sidebarOverlay.classList.remove('show'); });
    document.querySelectorAll('.nav-item').forEach(item => { item.addEventListener('click', () => { sidebar.classList.remove('open'); sidebarOverlay.classList.remove('show'); }); });
}

// Boot
fetchToken();
setTimeout(() => { if (window.lucide) lucide.createIcons(); }, 500);


/* ==========================================================================
   CUSTOM SELECT UI ENGINE
   ========================================================================== */
class CustomSelect {
    constructor(selectElement) {
        this.select = selectElement;
        
        // Skip if already initialized or if multiple (we only handle single select for now)
        if (this.select.classList.contains('custom-select-hidden') || this.select.multiple) return;
        
        this.select.classList.add('custom-select-hidden');
        
        this.wrapper = document.createElement('div');
        this.wrapper.className = 'custom-select-wrapper';
        this.select.parentNode.insertBefore(this.wrapper, this.select);
        this.wrapper.appendChild(this.select);
        
        this.trigger = document.createElement('div');
        this.trigger.className = 'custom-select-trigger';
        this.wrapper.appendChild(this.trigger);
        
        this.optionsContainer = document.createElement('div');
        this.optionsContainer.className = 'custom-options';
        this.wrapper.appendChild(this.optionsContainer);
        
        this.buildOptions();
        
        this.trigger.addEventListener('click', (e) => {
            e.stopPropagation();
            this.syncDisabledState();
            if (this.select.disabled) return;
            const isOpen = this.wrapper.classList.contains('open');
            document.querySelectorAll('.custom-select-wrapper').forEach(w => w.classList.remove('open'));
            if (!isOpen) this.wrapper.classList.add('open');
        });
        
        // Observe mutations (e.g. when app.js updates innerHTML of the select)
        this.observer = new MutationObserver(() => {
            this.buildOptions();
        });
        this.observer.observe(this.select, { attributes: true, childList: true, subtree: true });
    }

    syncDisabledState() {
        this.wrapper.classList.toggle('disabled', this.select.disabled);
        if (this.select.disabled) this.wrapper.classList.remove('open');
    }
    
    buildOptions() {
        this.optionsContainer.innerHTML = '';
        let selectedOption = null;
        
        Array.from(this.select.options).forEach((option, index) => {
            if (option.selected) selectedOption = option;
            
            const customOpt = document.createElement('div');
            customOpt.className = 'custom-option';
            if (option.selected) customOpt.classList.add('selected');
            customOpt.textContent = option.textContent;
            customOpt.dataset.value = option.value;
            
            customOpt.addEventListener('click', (e) => {
                e.stopPropagation();
                if (this.select.disabled) return;
                this.select.selectedIndex = index;
                this.trigger.textContent = option.textContent;
                this.wrapper.classList.remove('open');
                
                // Update selected class
                Array.from(this.optionsContainer.children).forEach(c => c.classList.remove('selected'));
                customOpt.classList.add('selected');
                
                // Dispatch change event for app.js to catch
                this.select.dispatchEvent(new Event('change', { bubbles: true }));
            });
            
            this.optionsContainer.appendChild(customOpt);
        });
        
        if (selectedOption) {
            this.trigger.textContent = selectedOption.textContent;
        } else if (this.select.options.length > 0) {
            this.trigger.textContent = this.select.options[0].textContent;
        } else {
            this.trigger.textContent = 'Select...';
        }
        this.syncDisabledState();
    }
    
    static init() {
        document.querySelectorAll('select').forEach(select => new CustomSelect(select));
        
        // Close dropdowns on outside click
        document.addEventListener('click', () => {
            document.querySelectorAll('.custom-select-wrapper').forEach(w => w.classList.remove('open'));
        });
        
        // Watch for dynamically added selects
        const bodyObserver = new MutationObserver((mutations) => {
            mutations.forEach(mutation => {
                mutation.addedNodes.forEach(node => {
                    if (node.nodeName === 'SELECT') {
                        new CustomSelect(node);
                    } else if (node.querySelectorAll) {
                        node.querySelectorAll('select').forEach(s => new CustomSelect(s));
                    }
                });
            });
        });
        bodyObserver.observe(document.body, { childList: true, subtree: true });
    }
}

// Initialize on boot
CustomSelect.init();
