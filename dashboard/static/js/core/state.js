export const state = {
    token: null,
    currentUser: { username: 'admin', role: 'admin', role_label: 'Manager', display_name: 'Admin', initials: 'A' },
    lastState: { rooms: {}, orders: {}, cleaning_requests: {}, issues: {}, guests: {} },
    checkinHistory: [],
    checkoutHistory: [],
    currentIssueFilter: 'all',
    checkoutRoomOptions: [],
    selectedCheckoutRoomId: '',
    guestSearchQuery: '',
    checkinRoomLock: null,
    checkinRoomLockPendingNav: false,
    orderRoomOptions: [],
    cleaningRoomOptions: [],
    guestManagementRows: [],
    guestManagementLoaded: false,
    guestStatusFilter: 'all',
    hkRestockArchive: JSON.parse(localStorage.getItem('hotelOS_hk_restock_archive') || '[]'),
    hkLostArchive: JSON.parse(localStorage.getItem('hotelOS_hk_lost_archive') || '[]'),
    cleaningArchive: JSON.parse(localStorage.getItem('hotelOS_cleaning_archive') || '[]'),
    selectedGuestRating: 0,
    alertsEnabled: localStorage.getItem('hotelOS_alerts_enabled') === '1',
    notifiedOrderStates: {},
    recentNotificationKeys: {}
};

export function storedToken() {
    return sessionStorage.getItem('hotelOS_token') || localStorage.getItem('hotelOS_token') || state.token;
}

export function authHeaders(extra = {}) {
    const headers = { ...extra };
    const t = storedToken();
    if (t) headers.Authorization = `Bearer ${t}`;
    return headers;
}

export function findRoom(roomId) {
    const id = String(roomId);
    if (!state.lastState || !state.lastState.rooms) return null;
    return state.lastState.rooms[id] || Object.values(state.lastState.rooms).find(r => String(r.room_id) === id) || null;
}
