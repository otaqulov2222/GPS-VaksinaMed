/** Brauzer manzilidan .html ni olib tashlash */
(function vmCanonicalUrl() {
    try {
        const path = (location.pathname || '').replace(/\\/g, '/');
        const m = path.match(/^\/([^/?#]+)\.html$/i);
        if (!m) return;
        const map = {
            index: '/',
            live: '/live',
            fuel: '/fuel',
            attendance: '/attendance',
            admin: '/admin',
            driver: '/driver',
            profile: '/profile',
            login: '/login',
        };
        const dest = map[m[1].toLowerCase()];
        if (dest != null) location.replace(dest + location.search + location.hash);
    } catch (e) {}
})();

'use strict';

async function vmApi(path, opts) {
    const opt = opts || {};
    const headers = Object.assign({ 'Content-Type': 'application/json' }, opt.headers || {});
    const timeoutMs = opt.timeoutMs != null ? Number(opt.timeoutMs) : 16000;
    const useAbort = !opt.signal && Number.isFinite(timeoutMs) && timeoutMs > 0;
    const ctrl = useAbort ? new AbortController() : null;
    const tid = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, timeoutMs) : null;
    try {
        const fetchOpts = Object.assign(
            { credentials: 'same-origin' },
            opt,
            { headers },
            ctrl ? { signal: ctrl.signal } : {}
        );
        delete fetchOpts.timeoutMs;
        delete fetchOpts.noRedirect;
        const r = await fetch(path, fetchOpts);
        let data = {};
        try { data = await r.json(); } catch (e) { data = {}; }
        if (r.status === 401 && !opt.noRedirect) {
            location.replace('/login');
            throw new Error('Kirish talab qilinadi');
        }
        if (!r.ok) throw new Error(data.error || ('Xato ' + r.status));
        return data;
    } catch (e) {
        if (e && (e.name === 'AbortError' || /aborted/i.test(String(e.message || '')))) {
            throw new Error('Server sekin javob berdi — qayta urinib ko‘ring');
        }
        throw e;
    } finally {
        if (tid) clearTimeout(tid);
    }
}

async function vmMe() {
    const d = await vmApi('/api/me');
    window.VM_USER = d.user;
    window._vmFaceEnrolled = !!d.faceEnrolled;
    if (d.vehicles && typeof applyFleetNameOverrides === 'function') {
        applyFleetNameOverrides(d.vehicles);
    }
    return d.user;
}

async function vmLogout() {
    try { await vmApi('/api/logout', { method: 'POST', body: '{}', noRedirect: true }); }
    catch (e) {}
    location.replace('/login');
}

function vmNormLabel(s) {
    return String(s || '').toLowerCase().replace(/[\s._-]+/g, '');
}

function vmSameLabel(a, b) {
    const x = vmNormLabel(a);
    const y = vmNormLabel(b);
    return !!x && x === y;
}

function vmIsStaff(user) {
    return !!user && (user.role === 'admin_pro' || user.role === 'admin');
}

function vmIsViewer(user) {
    return !!user && user.role === 'viewer';
}

/** Dashboard / Live / Fuel / Davomat hisobot — ko'rish */
function vmCanViewOps(user) {
    return vmIsStaff(user) || vmIsViewer(user);
}

/** Saqlash / o'zgartirish — faqat admin */
function vmCanWrite(user) {
    return vmIsStaff(user);
}

function vmIsDriver(user) {
    return !!user && user.role === 'driver';
}

function vmGatePage(user) {
    const path = (location.pathname || '').replace(/\\/g, '/');
    const onDriver = /\/driver(\.html)?$/.test(path);
    const onProfile = /\/profile(\.html)?$/.test(path);
    const onAttendance = /\/(attendance|davomat)(\.html)?$/.test(path);
    const onChek = /\/chek(\.html)?\/?$/.test(path);
    const onLogin = /\/login(\.html)?$/.test(path);
    if (onLogin) return;
    if (vmIsDriver(user)) {
        // Haydovchi: kabinet + profil + davomat + o'z cheklari
        if (!onDriver && !onProfile && !onAttendance && !onChek) location.replace('/driver');
        return;
    }
    if (onDriver && !vmCanViewOps(user)) {
        location.replace('/');
    }
}

/** Rolga qarab menyu / havolalar — haydovchiga admin menyu KO'RINMASIN */
function vmApplyRoleNav(user) {
    if (!user) return;
    const staff = vmCanViewOps(user);
    const drv = vmIsDriver(user);
    const isPro = user.role === 'admin_pro';

    document.querySelectorAll('.staff-only').forEach((el) => {
        el.style.display = staff ? '' : 'none';
        if (!staff) el.setAttribute('hidden', 'hidden');
        else el.removeAttribute('hidden');
    });
    document.querySelectorAll('.driver-only').forEach((el) => {
        el.style.display = drv ? '' : 'none';
        if (!drv) el.setAttribute('hidden', 'hidden');
        else el.removeAttribute('hidden');
    });
    // Audit va boshqa Admin Pro bo‘limlari — faqat admin_pro
    document.querySelectorAll('.pro-only').forEach((el) => {
        if (isPro) {
            el.style.display = '';
            el.style.visibility = 'visible';
            el.removeAttribute('hidden');
            el.removeAttribute('aria-hidden');
        } else {
            el.style.display = 'none';
            el.setAttribute('hidden', 'hidden');
            el.setAttribute('aria-hidden', 'true');
        }
    });

    if (drv) {
        document.querySelectorAll('.nav-rail .nav-links').forEach((nav) => {
            nav.querySelectorAll('a[href="/"], a[href="/index.html"], a[href="/fuel"], a[href="/fuel.html"], a[href="/live"], a[href="/live.html"], a[href="/admin"], a[href="/admin.html"], a[href="/audit"]').forEach((a) => {
                a.remove();
            });
            if (!nav.querySelector('a[href="/driver"], a[href="/driver.html"], #nav-driver')) {
                const kab = document.createElement('a');
                kab.href = '/driver';
                kab.id = 'nav-driver';
                kab.className = 'nav-link';
                kab.textContent = 'Kabinet';
                const firstLink = nav.querySelector('a.nav-link');
                if (firstLink) nav.insertBefore(kab, firstLink);
                else nav.appendChild(kab);
            }
        });
    }

    // Eski id lar (profile/index)
    ['nav-vhk', 'nav-fuel', 'btn-admin-panel', 'link-vhk', 'link-fuel', 'link-admin'].forEach((id) => {
        const el = document.getElementById(id);
        if (!el) return;
        if (staff) {
            el.style.display = '';
            el.removeAttribute('hidden');
        } else {
            el.style.display = 'none';
            el.setAttribute('hidden', 'hidden');
        }
    });
    ['nav-driver', 'link-driver'].forEach((id) => {
        const el = document.getElementById(id);
        if (!el) return;
        if (drv) {
            el.style.display = '';
            el.removeAttribute('hidden');
        } else {
            el.style.display = 'none';
            el.setAttribute('hidden', 'hidden');
        }
    });

    const hint = document.getElementById('profile-links-hint');
    if (hint) {
        hint.textContent = drv
            ? 'Faqat o‘z kabinetingiz va parolingiz. Admin / Boshqaruv menyulari haydovchiga ko‘rinmaydi.'
            : 'Admin panel orqali foydalanuvchilar, dorixonalar va GPS biriktirish boshqariladi.';
    }
}

function vmEnsureLiveNav() {
    const path = (location.pathname || '').replace(/\\/g, '/');
    const onLive = /\/live(\.html)?$/.test(path);
    // Kuzatuvchi ham Live ko‘radi (ops read)
    const staff = vmCanViewOps(window.VM_USER);
    const drv = vmIsDriver(window.VM_USER);

    document.querySelectorAll('.nav-rail .nav-links').forEach((nav) => {
        let link = nav.querySelector('a[href="/live"], a[href="/live.html"], a[href="live.html"], #nav-live');
        // Haydovchi: Live umuman bo‘lmasin
        if (drv || (!staff && window.VM_USER)) {
            if (link) link.remove();
            return;
        }
        if (!staff && !window.VM_USER) {
            // Hali login yuklanmagan — Live inject qilma
            if (link) {
                link.classList.add('staff-only');
                link.setAttribute('hidden', 'hidden');
            }
            return;
        }
        if (!link) {
            link = document.createElement('a');
            link.href = '/live';
            link.className = 'nav-link staff-only';
            link.id = 'nav-live';
            link.textContent = 'Live';
            const fuel = nav.querySelector('#nav-fuel, a[href="/fuel"], a[href="/fuel.html"], a[href="fuel.html"], a[href*="fuel"]');
            const dav = nav.querySelector('#nav-davomat, a[href="/attendance"], a[href="/attendance.html"], a[href*="attendance"]');
            if (fuel) fuel.insertAdjacentElement('afterend', link);
            else if (dav) dav.insertAdjacentElement('beforebegin', link);
            else nav.appendChild(link);
        } else {
            link.textContent = 'Live';
            link.href = '/live';
            link.id = link.id || 'nav-live';
            link.classList.add('staff-only');
        }
        link.removeAttribute('hidden');
        link.style.display = '';
        link.style.visibility = 'visible';
        link.classList.toggle('on', onLive);
        if (onLive) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
    });
}

function vmEnsureDavomatNav() {
    const path = (location.pathname || '').replace(/\\/g, '/');
    const onAtt = /\/(attendance|davomat)(\.html)?$/.test(path);
    const faceOn = !!window._vmFaceEnrolled;

    document.querySelectorAll('.nav-rail .nav-links').forEach((nav) => {
        let link = nav.querySelector('a[href="/attendance"], a[href="/attendance.html"], a[href="attendance.html"], #nav-davomat');
        if (!link) {
            link = document.createElement('a');
            link.href = '/attendance';
            link.className = 'nav-link';
            link.id = 'nav-davomat';
            link.textContent = 'Davomat';
            const fuel = nav.querySelector('#nav-fuel, a[href="/fuel"], a[href="/fuel.html"], a[href="fuel.html"]');
            if (fuel) fuel.insertAdjacentElement('afterend', link);
            else {
                const dash = nav.querySelector('a[href="/"], a[href="/index.html"]');
                if (dash) dash.insertAdjacentElement('afterend', link);
                else nav.insertBefore(link, nav.firstChild);
            }
        } else {
            link.textContent = 'Davomat';
            link.href = '/attendance';
        }
        // Haydovchi va staff — hammaga ko'rinsin
        link.removeAttribute('hidden');
        link.style.display = '';
        link.classList.toggle('on', onAtt);
        if (onAtt) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
    });

    document.querySelectorAll('.nav-rail .nav-foot').forEach((foot) => {
        // Eski alohida Face tugmasini olib tashlash
        foot.querySelectorAll('a.vm-face-status').forEach((el) => el.remove());

        const profil = foot.querySelector('a[href="/profile"], a[href="/profile.html"], a[href="profile.html"]');
        if (!profil) return;

        profil.classList.add('nav-profil-row');
        // "Profil" matnini birinchi span ichida saqlash
        let label = profil.querySelector('.nav-profil-label');
        if (!label) {
            label = document.createElement('span');
            label.className = 'nav-profil-label';
            const existing = (profil.textContent || 'Profil').replace(/\s*Face ulan(gan|magan)\s*/gi, '').trim() || 'Profil';
            // Ichidagi eski statusni tozalab, faqat Profil qoldirish
            profil.querySelectorAll('.vm-face-status').forEach((el) => el.remove());
            while (profil.firstChild) profil.removeChild(profil.firstChild);
            label.textContent = existing;
            profil.appendChild(label);
        }

        let st = profil.querySelector('.vm-face-status');
        if (!st) {
            st = document.createElement('span');
            st.className = 'vm-face-status';
            profil.appendChild(st);
        }
        st.classList.add('on');
        st.classList.remove('off');
        st.innerHTML = '<i></i> Davomat';
        st.setAttribute('aria-label', 'Ofis zonasida davomat');
    });
}

function vmEnsurePanelNav() {
    const path = (location.pathname || '').replace(/\\/g, '/');
    const onAdmin = /\/admin(\.html)?$/.test(path);
    const staff = vmIsStaff(window.VM_USER);
    const drv = vmIsDriver(window.VM_USER);
    const label = (window.VM_USER && window.VM_USER.role === 'admin_pro') ? 'Admin Pro' : 'Panel';

    document.querySelectorAll('.nav-rail .nav-links').forEach((nav) => {
        let link = nav.querySelector(
            '#btn-admin-panel, a[href="/admin"], a[href="/admin.html"], a[href="admin.html"]'
        );
        // Haydovchi: Panel bo‘lmasin
        if (drv || (!staff && window.VM_USER)) {
            if (link) link.remove();
            return;
        }
        if (!staff && !window.VM_USER) {
            if (link) {
                link.classList.add('staff-only');
                link.setAttribute('hidden', 'hidden');
                link.style.display = 'none';
            }
            return;
        }
        if (!link) {
            link = document.createElement('a');
            link.href = '/admin';
            link.className = 'nav-link staff-only';
            link.id = 'btn-admin-panel';
            link.textContent = label;
            const dav = nav.querySelector('#nav-davomat, a[href="/attendance"], a[href="/attendance.html"], a[href*="attendance"]');
            const live = nav.querySelector('#nav-live, a[href="/live"], a[href="/live.html"], a[href*="live"]');
            if (dav) dav.insertAdjacentElement('afterend', link);
            else if (live) live.insertAdjacentElement('afterend', link);
            else nav.appendChild(link);
        } else {
            link.href = '/admin';
            link.id = link.id || 'btn-admin-panel';
            link.classList.add('staff-only', 'nav-link');
            link.textContent = label;
        }
        link.removeAttribute('hidden');
        link.style.display = '';
        link.style.visibility = 'visible';
        link.classList.toggle('on', onAdmin);
        if (onAdmin) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
    });
}

function vmEnsureAuditNav() {
    const path = (location.pathname || '').replace(/\\/g, '/');
    const onAudit = /\/audit(\.html)?$/.test(path);
    const isPro = !!(window.VM_USER && window.VM_USER.role === 'admin_pro');

    document.querySelectorAll('.nav-rail .nav-links').forEach((nav) => {
        let link = nav.querySelector('a[href="/audit"], a[href="/audit.html"], #nav-audit');
        if (!isPro) {
            if (link) link.remove();
            return;
        }
        if (!link) {
            link = document.createElement('a');
            link.href = '/audit';
            link.className = 'nav-link pro-only';
            link.id = 'nav-audit';
            link.textContent = 'Oxirgi amallar';
            const panel = nav.querySelector('#btn-admin-panel, a[href="/admin"], a[href="/admin.html"], a[href="admin.html"]');
            const chek = nav.querySelector('#nav-chek, a[href="/chek"]');
            if (chek) chek.insertAdjacentElement('afterend', link);
            else if (panel) panel.insertAdjacentElement('afterend', link);
            else nav.appendChild(link);
        } else {
            link.href = '/audit';
            link.id = link.id || 'nav-audit';
            link.textContent = 'Oxirgi amallar';
            link.classList.add('pro-only', 'nav-link');
        }
        link.removeAttribute('hidden');
        link.removeAttribute('aria-hidden');
        link.style.display = '';
        link.style.visibility = 'visible';
        link.classList.toggle('on', onAudit);
        if (onAudit) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
    });
}

function vmEnsureChekNav() {
    const path = (location.pathname || '').replace(/\\/g, '/');
    const onChek = /\/chek\/?$/.test(path);
    // Kuzatuvchi Chek ro‘yxatini o‘qiydi
    const staff = vmCanViewOps(window.VM_USER);
    const drv = vmIsDriver(window.VM_USER);

    document.querySelectorAll('.nav-rail .nav-links').forEach((nav) => {
        let link = nav.querySelector('a[href="/chek"], a[href="/chek.html"], #nav-chek');
        if (!staff && !drv && window.VM_USER) {
            if (link) link.remove();
            return;
        }
        if (!staff && !drv && !window.VM_USER) {
            if (link) {
                link.classList.add('staff-only');
                link.setAttribute('hidden', 'hidden');
            }
            return;
        }
        if (!link) {
            link = document.createElement('a');
            link.href = '/chek';
            link.className = drv ? 'nav-link' : 'nav-link staff-only';
            link.id = 'nav-chek';
            link.textContent = 'Chek';
            const anchor = nav.querySelector('#btn-admin-panel, a[href="/admin"], a[href="/admin.html"], a[href="admin.html"], #nav-davomat, a[href="/attendance"]');
            if (anchor) anchor.insertAdjacentElement('afterend', link);
            else nav.appendChild(link);
        } else {
            link.textContent = 'Chek';
            link.href = '/chek';
            link.id = link.id || 'nav-chek';
            if (drv) link.classList.remove('staff-only');
            else link.classList.add('staff-only');
        }
        link.removeAttribute('hidden');
        link.style.display = '';
        link.style.visibility = 'visible';
        link.classList.toggle('on', onChek);
        if (onChek) {
            link.setAttribute('aria-current', 'page');
            nav.querySelectorAll('a.nav-link.on').forEach((a) => {
                if (a !== link) {
                    a.classList.remove('on');
                    a.removeAttribute('aria-current');
                }
            });
        } else {
            link.removeAttribute('aria-current');
        }
    });
}

function vmApplyChrome(user) {
    if (!user) return;
    vmApplyRoleNav(user);
    vmApplyReadonly(user);
    vmEnsureLiveNav();
    vmEnsureDavomatNav();
    vmEnsurePanelNav();
    vmEnsureChekNav();
    vmEnsureAuditNav();
    const name = document.getElementById('tb-user-name');
    const role = document.getElementById('tb-user-role');
    const panel = document.getElementById('btn-admin-panel');
    if (name) name.textContent = user.username || user.name || '—';
    if (role) {
        const roleLabel = user.role === 'admin_pro' ? 'Admin Pro'
            : (user.role === 'driver' ? 'Haydovchi'
                : (user.role === 'admin' ? 'Admin'
                    : (user.role === 'viewer' ? 'Kuzatuvchi' : '')));
        const shown = name ? name.textContent : (user.username || '');
        if (roleLabel && !vmSameLabel(shown, roleLabel) && !vmSameLabel(shown, 'admin')) {
            role.hidden = false;
            role.textContent = roleLabel;
            role.className = 'tb-role ' + (user.role === 'admin_pro' ? 'tb-role-pro'
                : (user.role === 'viewer' ? 'tb-role-viewer' : 'tb-role-admin'));
        } else {
            role.hidden = true;
            role.textContent = '';
        }
    }
    if (panel) {
        if (vmCanViewOps(user)) {
            panel.style.display = '';
            panel.removeAttribute('hidden');
            panel.textContent = user.role === 'admin_pro' ? 'Admin Pro'
                : (user.role === 'viewer' ? 'Kuzatuv' : 'Panel');
            panel.setAttribute('href', '/admin');
        } else {
            panel.style.display = 'none';
            panel.setAttribute('hidden', 'hidden');
        }
    }
    vmEnhanceNavRail(user);
}

const VM_NAV_ICONS = {
    dash: '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" shape-rendering="geometricPrecision"><rect x="2" y="2" width="7" height="7" rx="2" fill="currentColor" fill-opacity="0.14" stroke="currentColor" stroke-width="1.65"/><rect x="11" y="2" width="7" height="7" rx="2" fill="currentColor" fill-opacity="0.14" stroke="currentColor" stroke-width="1.65"/><rect x="2" y="11" width="7" height="7" rx="2" fill="currentColor" fill-opacity="0.14" stroke="currentColor" stroke-width="1.65"/><rect x="11" y="11" width="7" height="7" rx="2" fill="currentColor" fill-opacity="0.14" stroke="currentColor" stroke-width="1.65"/></svg>',
    fuel: '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke-linecap="round" stroke-linejoin="round" shape-rendering="geometricPrecision"><path d="M3 17V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v12" fill="currentColor" fill-opacity="0.14" stroke="currentColor" stroke-width="1.65"/><path d="M2 17h12" stroke="currentColor" stroke-width="1.65"/><rect x="5" y="5" width="6" height="4" rx="1" stroke="currentColor" stroke-width="1.5"/><path d="M13 8h2a2 2 0 0 1 2 2v4a1.5 1.5 0 0 0 2 0V7l-2-2" stroke="currentColor" stroke-width="1.65"/></svg>',
    live: '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke-linecap="round" shape-rendering="geometricPrecision"><circle cx="10" cy="10" r="2.2" fill="currentColor"/><path d="M6.8 6.8a4.5 4.5 0 0 0 0 6.4M13.2 6.8a4.5 4.5 0 0 1 0 6.4" stroke="currentColor" stroke-width="1.65"/><path d="M4.2 4.2a8.2 8.2 0 0 0 0 11.6M15.8 4.2a8.2 8.2 0 0 1 0 11.6" stroke="currentColor" stroke-width="1.65"/></svg>',
    att: '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke-linecap="round" stroke-linejoin="round" shape-rendering="geometricPrecision"><rect x="3" y="4" width="14" height="13" rx="2.5" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="1.65"/><path d="M7 2v3M13 2v3M3 8h14" stroke="currentColor" stroke-width="1.65"/><path d="M7 12.5l2 2 4-4" stroke="currentColor" stroke-width="1.75"/></svg>',
    admin: '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke-linecap="round" stroke-linejoin="round" shape-rendering="geometricPrecision"><path d="M10 2L3.5 4.6v4.6c0 4.2 2.8 7.5 6.5 8.8 3.7-1.3 6.5-4.6 6.5-8.8V4.6L10 2z" fill="currentColor" fill-opacity="0.14" stroke="currentColor" stroke-width="1.65"/><path d="M7.2 10.2l2 2 3.8-4" stroke="currentColor" stroke-width="1.75"/></svg>',
    chek: '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke-linecap="round" stroke-linejoin="round" shape-rendering="geometricPrecision"><path d="M4 3h12v14.5l-2-1.3-2 1.3-2-1.3-2 1.3-2-1.3-2 1.3V3z" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="1.65"/><path d="M7 7h6M7 10h6M7 13h4" stroke="currentColor" stroke-width="1.6"/></svg>',
    driver: '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke-linecap="round" stroke-linejoin="round" shape-rendering="geometricPrecision"><circle cx="10" cy="10" r="7.5" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="1.65"/><circle cx="10" cy="10" r="2" stroke="currentColor" stroke-width="1.6"/><path d="M10 12v5.5M3 8.5l5 1.3M17 8.5l-5 1.3" stroke="currentColor" stroke-width="1.6"/></svg>',
    profile: '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke-linecap="round" stroke-linejoin="round" shape-rendering="geometricPrecision"><circle cx="10" cy="6.5" r="3" fill="currentColor" fill-opacity="0.15" stroke="currentColor" stroke-width="1.65"/><path d="M3.5 17c1.4-2.8 3.8-4 6.5-4s5.1 1.2 6.5 4" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="1.65"/></svg>',
    exit: '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke-linecap="round" stroke-linejoin="round" shape-rendering="geometricPrecision"><path d="M8 17H4.5A1.5 1.5 0 0 1 3 15.5v-11A1.5 1.5 0 0 1 4.5 3H8M13 14l4-4-4-4M17 10H8" stroke="currentColor" stroke-width="1.75"/></svg>',
    collapse: '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke-linecap="round" stroke-linejoin="round" shape-rendering="geometricPrecision"><path d="M12.5 15l-5-5 5-5" stroke="currentColor" stroke-width="2"/></svg>'
};

function _vmNavIconKey(el) {
    const href = (el.getAttribute('href') || '').toLowerCase();
    const id = (el.id || '').toLowerCase();
    if (href === '/' || href.endsWith('/index.html')) return 'dash';
    if (href.includes('fuel') || id.includes('fuel')) return 'fuel';
    if (href.includes('live') || id.includes('live')) return 'live';
    if (href.includes('attendance') || href.includes('davomat') || id.includes('davomat')) return 'att';
    if (href.includes('admin') || id.includes('admin')) return 'admin';
    if (href.includes('chek') || id.includes('chek')) return 'chek';
    if (href.includes('driver') || id.includes('driver')) return 'driver';
    if (href.includes('profile')) return 'profile';
    return 'dash';
}

function _vmDecorateNavLink(a) {
    if (!a || a.nodeType !== 1) return;
    if (a.classList.contains('nav-logout') || a.classList.contains('nav-user-exit')) return;
    const isProfilRow = a.classList.contains('nav-profil-row');
    if (a.querySelector('.nav-ico')) return;

    const iconSvg = VM_NAV_ICONS[_vmNavIconKey(a)] || VM_NAV_ICONS.dash;
    if (isProfilRow) {
        const ico = document.createElement('span');
        ico.className = 'nav-ico';
        ico.setAttribute('aria-hidden', 'true');
        ico.innerHTML = iconSvg;
        a.insertBefore(ico, a.firstChild);
        a.setAttribute('title', 'Profil');
        return;
    }
    const labelTxt = (a.textContent || '').trim();
    if (!labelTxt) return;
    a.setAttribute('title', labelTxt);
    a.textContent = '';
    const ico = document.createElement('span');
    ico.className = 'nav-ico';
    ico.setAttribute('aria-hidden', 'true');
    ico.innerHTML = iconSvg;
    const lbl = document.createElement('span');
    lbl.className = 'nav-lbl';
    lbl.textContent = labelTxt;
    a.appendChild(ico);
    a.appendChild(lbl);
}

function vmEnhanceNavRail(user) {
    try {
        if (localStorage.getItem('vm_nav_collapsed') === '1' && window.innerWidth > 980) {
            document.body.classList.add('nav-collapsed');
        }
    } catch (e) {}

    document.querySelectorAll('.nav-rail').forEach((rail) => {
        const brand = rail.querySelector('.nav-brand');
        if (brand && !brand.querySelector('.nav-collapse-btn')) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'nav-collapse-btn';
            btn.title = 'Menyuni yigʻish / ochish';
            btn.setAttribute('aria-label', 'Menyuni yigʻish / ochish');
            btn.innerHTML = VM_NAV_ICONS.collapse;
            btn.addEventListener('click', () => {
                const next = !document.body.classList.contains('nav-collapsed');
                document.body.classList.toggle('nav-collapsed', next);
                try { localStorage.setItem('vm_nav_collapsed', next ? '1' : '0'); } catch (e) {}
            });
            brand.appendChild(btn);
        }

        const navLinks = rail.querySelector('.nav-links');
        if (navLinks) {
            // Guruh sarlavhalari (Sahifalar bo'limi yo'q sahifalarda)
            if (!navLinks.closest('.nav-section-pages') && !navLinks.querySelector('.nav-grp-lbl')) {
                const first = navLinks.querySelector('a.nav-link:not([hidden])');
                if (first) {
                    const g1 = document.createElement('div');
                    g1.className = 'nav-grp-lbl';
                    g1.textContent = 'Asosiy';
                    navLinks.insertBefore(g1, first);
                }
                const dav = navLinks.querySelector('#nav-davomat, a[href="/attendance"]');
                if (dav) {
                    const g2 = document.createElement('div');
                    g2.className = 'nav-grp-lbl';
                    g2.textContent = 'Tizim';
                    navLinks.insertBefore(g2, dav);
                }
            }
            navLinks.querySelectorAll('a.nav-link').forEach(_vmDecorateNavLink);
            if (!navLinks.dataset.vmObs) {
                navLinks.dataset.vmObs = '1';
                const obs = new MutationObserver(() => {
                    navLinks.querySelectorAll('a.nav-link').forEach(_vmDecorateNavLink);
                });
                obs.observe(navLinks, { childList: true, subtree: true });
            }
        }

        const foot = rail.querySelector('.nav-foot');
        if (foot) {
            foot.querySelectorAll('a.nav-link').forEach(_vmDecorateNavLink);
            if (user && !foot.querySelector('.nav-user-card')) {
                const full = String(user.name || user.username || 'Foydalanuvchi').trim();
                const parts = full.split(/\s+/).filter(Boolean);
                const ini = (parts.length >= 2 ? (parts[0][0] + parts[1][0]) : full.slice(0, 2)).toUpperCase();
                const roleMap = {
                    admin_pro: 'Admin Pro',
                    admin: 'Admin',
                    viewer: 'Kuzatuvchi',
                    driver: 'Haydovchi'
                };
                const roleTxt = roleMap[user.role] || user.role || '';
                const card = document.createElement('div');
                card.className = 'nav-user-card';

                const ava = document.createElement('div');
                ava.className = 'nav-user-ava';
                ava.textContent = ini;

                const meta = document.createElement('div');
                meta.className = 'nav-user-meta';
                const nm = document.createElement('div');
                nm.className = 'nav-user-nm';
                nm.textContent = full;
                const rl = document.createElement('div');
                rl.className = 'nav-user-rl';
                rl.textContent = roleTxt;
                meta.appendChild(nm);
                if (roleTxt) meta.appendChild(rl);

                const exitBtn = document.createElement('button');
                exitBtn.type = 'button';
                exitBtn.className = 'nav-user-exit';
                exitBtn.title = 'Tizimdan chiqish';
                exitBtn.setAttribute('aria-label', 'Tizimdan chiqish');
                exitBtn.innerHTML = VM_NAV_ICONS.exit;
                exitBtn.addEventListener('click', () => vmLogout());

                card.appendChild(ava);
                card.appendChild(meta);
                card.appendChild(exitBtn);
                foot.insertBefore(card, foot.firstChild);
            }
        }

        if (!rail.dataset.vmCloseBind) {
            rail.dataset.vmCloseBind = '1';
            rail.addEventListener('click', (e) => {
                if (window.innerWidth <= 980 && e.target.closest('a.nav-link, button.tab')) {
                    const cb = document.getElementById('nav-open');
                    if (cb) cb.checked = false;
                }
            });
        }
    });
}

if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', () => vmEnhanceNavRail(window.VM_USER || null));
}

/** Kuzatuvchi: saqlash / o'chirish / stamp tugmalarini yashirish */
function vmApplyReadonly(user) {
    if (!vmIsViewer(user)) {
        document.body.classList.remove('role-viewer', 'vm-readonly');
        return;
    }
    document.body.classList.add('role-viewer', 'vm-readonly');
    if (document.getElementById('vm-readonly-css')) return;
    const st = document.createElement('style');
    st.id = 'vm-readonly-css';
    st.textContent = [
        'body.vm-readonly .write-only,',
        'body.vm-readonly .pro-only,',
        'body.vm-readonly #form-add,',
        'body.vm-readonly #form-drv,',
        'body.vm-readonly [data-write],',
        'body.vm-readonly .att-btn-in,',
        'body.vm-readonly .att-btn-out,',
        'body.vm-readonly #btn-save-set,',
        'body.vm-readonly #btn-here,',
        'body.vm-readonly #btn-qr-rotate,',
        'body.vm-readonly button[id^="btn-save"],',
        'body.vm-readonly button[id*="delete"],',
        'body.vm-readonly button[id*="ochir"],',
        'body.vm-readonly .av-continue { display: none !important; }',
        'body.vm-readonly input[type="password"],',
        'body.vm-readonly textarea[name],',
        'body.vm-readonly .u-inp { pointer-events: none; opacity: 0.85; }',
        'body.vm-readonly .tb-role-viewer { background:#0f766e; color:#ecfdf5; }',
        'body.vm-readonly::after { content:"FAQAT KO\\2018RISH — o\\2018zgartirish mumkin emas";',
        'position:fixed;left:12px;bottom:12px;z-index:9999;background:#0f766e;color:#fff;',
        'font:650 11px/1.2 system-ui,sans-serif;padding:8px 12px;border-radius:10px;',
        'box-shadow:0 8px 20px rgba(15,118,110,.35);pointer-events:none; }'
    ].join('\n');
    document.head.appendChild(st);
}

window.vmApplyRoleNav = vmApplyRoleNav;
window.vmApplyChrome = vmApplyChrome;
window.vmApplyReadonly = vmApplyReadonly;
window.vmGatePage = vmGatePage;
window.vmMe = vmMe;
window.vmApi = vmApi;
window.vmIsStaff = vmIsStaff;
window.vmIsViewer = vmIsViewer;
window.vmCanViewOps = vmCanViewOps;
window.vmCanWrite = vmCanWrite;
window.vmIsDriver = vmIsDriver;

function vmStartHeartbeat() {
    if (window._vmHeartbeat) return;
    window._vmHeartbeat = setInterval(() => {
        fetch('/api/ping', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' })
            .then(r => { if (r.status === 401) location.replace('/login'); })
            .catch(() => {});
    }, 60000);
}

/** Mobil menyuni yopish (tab/link bosilganda) */
function vmCloseNav() {
    const cb = document.getElementById('nav-open');
    if (cb) cb.checked = false;
}

/** Link navigatsiyasidan oldin menyuni yopish — iOS touch uchun ishonchli */
function vmBindNavClose() {
    if (window._vmNavCloseBound) return;
    window._vmNavCloseBound = true;
    const closeIfNavLink = (e) => {
        const t = e.target && e.target.closest
            ? e.target.closest('.nav-rail a[href], .nav-rail .tab, .nav-rail button.tab')
            : null;
        if (t) vmCloseNav();
    };
    document.addEventListener('click', closeIfNavLink, true);
    document.addEventListener('touchend', closeIfNavLink, { capture: true, passive: true });
}

/** Parol maydonlariga ko'zcha — yozilayotgan parolni ko'rish */
const VM_PW_EYE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';

function vmTogglePasswordInput(inp, btn) {
    if (!inp) return;
    const show = inp.type === 'password';
    try {
        inp.type = show ? 'text' : 'password';
    } catch (_e) {
        const next = document.createElement('input');
        next.type = show ? 'text' : 'password';
        ['id', 'name', 'value', 'placeholder', 'autocomplete', 'className'].forEach((k) => {
            if (inp[k] != null) next[k] = inp[k];
        });
        next.className = inp.className;
        if (inp.getAttribute('style')) next.setAttribute('style', inp.getAttribute('style'));
        Array.from(inp.attributes).forEach((a) => {
            if (!next.hasAttribute(a.name) && a.name !== 'type') next.setAttribute(a.name, a.value);
        });
        inp.parentNode.replaceChild(next, inp);
        inp = next;
    }
    if (btn) {
        btn.classList.toggle('on', show);
        btn.title = show ? "Parolni yashirish" : "Parolni ko'rsatish";
        btn.setAttribute('aria-label', btn.title);
        const eyeOn = btn.querySelector('#eye-on, .eye-on');
        const eyeOff = btn.querySelector('#eye-off, .eye-off');
        if (eyeOn && eyeOff) {
            eyeOn.style.display = show ? 'none' : 'block';
            eyeOff.style.display = show ? 'block' : 'none';
        }
    }
}

function vmPasswordEyeTarget(btn) {
    if (!btn) return null;
    const id = btn.getAttribute('data-for');
    if (id) {
        const byId = document.getElementById(id);
        if (byId) return byId;
    }
    const wrap = btn.closest('.pw-wrap');
    if (wrap) {
        const inp = wrap.querySelector('input[type="password"], input[type="text"]');
        if (inp) return inp;
    }
    if (btn.id === 'pw-eye') return document.getElementById('p');
    return null;
}

/** Bitta global click — dublikat listenerlar ochib-yopib qo'ymasin */
function vmBindPasswordEyeDelegate() {
    if (window.__VM_PW_EYE_DELEGATE) return;
    window.__VM_PW_EYE_DELEGATE = true;
    document.addEventListener('click', (e) => {
        const btn = e.target && e.target.closest && e.target.closest('.pw-eye, button.pw-toggle, #pw-eye');
        if (!btn) return;
        const inp = vmPasswordEyeTarget(btn);
        if (!inp) return;
        e.preventDefault();
        e.stopPropagation();
        vmTogglePasswordInput(inp, btn);
    }, true);
}

function vmEnsurePasswordEye(inp) {
    if (!inp || inp.nodeType !== 1) return;
    if (inp.type !== 'password' && inp.type !== 'text') return;
    if (inp.getAttribute('aria-hidden') === 'true' || inp.tabIndex === -1) {
        try {
            const st = window.getComputedStyle(inp);
            if (st.display === 'none' || inp.name === 'prevent_autofill_pass') return;
        } catch (_e) {
            return;
        }
    }
    if (inp.name === 'prevent_autofill_pass') return;

    let wrap = inp.closest('.pw-wrap');
    if (!wrap) {
        wrap = document.createElement('div');
        wrap.className = 'pw-wrap';
        const parent = inp.parentNode;
        if (!parent) return;
        parent.insertBefore(wrap, inp);
        wrap.appendChild(inp);
    }

    // data-for bo'yicha mavjud tugma
    let btn = null;
    if (inp.id) {
        btn = wrap.querySelector('.pw-eye[data-for="' + inp.id + '"]')
            || document.querySelector('.pw-eye[data-for="' + inp.id + '"]');
    }
    if (!btn) btn = wrap.querySelector('.pw-eye');

    // dublikatlarni tozalash
    const eyes = Array.from(wrap.querySelectorAll('.pw-eye'));
    eyes.forEach((el, i) => {
        if (btn && el !== btn) el.remove();
        else if (!btn && i > 0) el.remove();
    });
    if (!btn) btn = wrap.querySelector('.pw-eye');

    if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pw-eye';
        if (inp.id) btn.setAttribute('data-for', inp.id);
        btn.title = "Parolni ko'rsatish";
        btn.setAttribute('aria-label', "Parolni ko'rsatish");
        btn.innerHTML = VM_PW_EYE_SVG;
        wrap.appendChild(btn);
    } else if (inp.id && !btn.getAttribute('data-for')) {
        btn.setAttribute('data-for', inp.id);
    }
    btn.type = 'button';
    inp.dataset.pwEyeBound = '1';
    btn.dataset.bound = 'delegate';
}

function vmInitPasswordEyes(root) {
    vmBindPasswordEyeDelegate();
    const scope = root && root.querySelectorAll ? root : document;
    scope.querySelectorAll('input[type="password"]').forEach(vmEnsurePasswordEye);
    // HTML dagi tayyor ko'zlar — data-for bog'lanishini tekshir
    scope.querySelectorAll('.pw-eye[data-for]').forEach((btn) => {
        const id = btn.getAttribute('data-for');
        const inp = id ? document.getElementById(id) : null;
        if (inp) vmEnsurePasswordEye(inp);
        btn.dataset.bound = 'delegate';
    });
}

window.vmTogglePasswordInput = vmTogglePasswordInput;
window.vmInitPasswordEyes = vmInitPasswordEyes;
window.vmEnsurePasswordEye = vmEnsurePasswordEye;
window.vmBindPasswordEyeDelegate = vmBindPasswordEyeDelegate;

/** Gorizontal scroll kerak bo‘ladigan konteynerlar */
var VM_HSCROLL_SEL = [
    '.app-main .topbar .acts',
    '.app-main .topbar .tb-actions',
    '.driver-strip-wrap',
    '.scroll-x',
    '.table-wrap',
    '.subtabs',
    '.day-pills',
    '.chips',
    '.row-btns',
    '.daily-tools',
    '.jl-actions',
    '.card-h .row-btns'
].join(', ');

/** Faqat gorizontal — vertikal gildirakni ham chap-o‘ngga */
var VM_HSCROLL_ALWAYS = [
    '.app-main .topbar .acts',
    '.app-main .topbar .tb-actions',
    '.driver-strip-wrap',
    '.subtabs',
    '.day-pills'
].join(', ');

function vmCanScrollX(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.scrollWidth <= el.clientWidth + 1) return false;
    const st = window.getComputedStyle(el);
    const ox = st.overflowX;
    return ox === 'auto' || ox === 'scroll' || ox === 'overlay';
}

function vmCanScrollY(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.scrollHeight <= el.clientHeight + 1) return false;
    const st = window.getComputedStyle(el);
    const oy = st.overflowY;
    return oy === 'auto' || oy === 'scroll' || oy === 'overlay';
}

/** Sichqoncha gildiragi → gorizontal scroll (bitta element) */
function vmEnableWheelXScroll(el) {
    if (!el || el.dataset.wheelScroll === '1') return;
    el.dataset.wheelScroll = '1';
    el.addEventListener('wheel', (e) => {
        if (!vmCanScrollX(el)) return;
        const dx = e.deltaX;
        const dy = e.deltaY;
        const always = el.matches(VM_HSCROLL_ALWAYS);
        const canY = vmCanScrollY(el);
        let delta;
        if (Math.abs(dx) > Math.abs(dy)) delta = dx;
        else if (!canY || always || e.shiftKey) delta = dy;
        else return;
        if (!delta) return;
        const max = el.scrollWidth - el.clientWidth;
        const next = Math.max(0, Math.min(max, el.scrollLeft + delta));
        if (next !== el.scrollLeft) {
            e.preventDefault();
            el.scrollLeft = next;
        }
    }, { passive: false });
}

function vmBindHScrollWheels(root) {
    const scope = root && root.querySelectorAll ? root : document;
    scope.querySelectorAll(VM_HSCROLL_SEL).forEach(vmEnableWheelXScroll);
}

/** Dinamik jadvallar (scroll-x) uchun ham ishlasin */
function vmInstallHScrollDelegation() {
    if (window._vmHScrollDelegated) return;
    window._vmHScrollDelegated = true;
    document.addEventListener('wheel', (e) => {
        if (e.ctrlKey || e.defaultPrevented) return;
        let el = e.target;
        if (el && el.nodeType !== 1) el = el.parentElement;
        while (el && el !== document.body && el !== document.documentElement) {
            if (el.matches && el.matches(VM_HSCROLL_SEL) && vmCanScrollX(el)) {
                const dx = e.deltaX;
                const dy = e.deltaY;
                const always = el.matches(VM_HSCROLL_ALWAYS);
                const canY = vmCanScrollY(el);
                let delta;
                if (Math.abs(dx) > Math.abs(dy)) delta = dx;
                else if (!canY || always || e.shiftKey) delta = dy;
                else {
                    el = el.parentElement;
                    continue;
                }
                if (!delta) return;
                const max = el.scrollWidth - el.clientWidth;
                const next = Math.max(0, Math.min(max, el.scrollLeft + delta));
                if (next !== el.scrollLeft) {
                    e.preventDefault();
                    el.scrollLeft = next;
                }
                return;
            }
            el = el.parentElement;
        }
    }, { passive: false, capture: true });
}

function vmInitHScroll() {
    vmInstallHScrollDelegation();
    vmBindHScrollWheels(document);
    vmBindNavClose();
    vmInitPasswordEyes(document);
}

/** Ichki AI/FAQ yordamchi (login dan tashqari) */
function vmLoadSupportChat() {
    const path = (location.pathname || '').replace(/\\/g, '/');
    if (/\/login(\.html)?$/.test(path)) return;
    if (window._vmSupportAssets) return;
    window._vmSupportAssets = true;
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = 'support-chat.css?v=16';
    document.head.appendChild(css);
    const s = document.createElement('script');
    s.src = 'support-chat.js?v=12';
    s.defer = true;
    document.head.appendChild(s);
}

/** Hujjat muddati badge — barcha bo'limlarda (haydovchidan tashqari) */
function vmDocsBadgeHost() {
    return document.querySelector('.app-main .topbar .acts, .app-main .topbar .tb-actions, .topbar .acts, .topbar .tb-actions');
}

function vmEnsureDocsBadgeEl() {
    let el = document.getElementById('docs-badge');
    if (el) return el;
    const host = vmDocsBadgeHost();
    if (!host) return null;
    el = document.createElement('span');
    el.id = 'docs-badge';
    el.className = 'badge badge-bad vm-docs-badge';
    el.style.display = 'none';
    el.setAttribute('role', 'button');
    el.tabIndex = 0;
    host.insertBefore(el, host.firstChild);
    return el;
}

function vmDocsBadgeGo() {
    const path = (location.pathname || '').replace(/\\/g, '/');
    const onFuel = /\/fuel(\.html)?$/.test(path);
    if (onFuel && typeof window.setTab === 'function') {
        try { window.setTab('docs'); return; } catch (e) {}
    }
    if (onFuel) {
        location.hash = 'docs';
        return;
    }
    location.href = '/fuel#docs';
}

function vmPaintDocsBadge(payload) {
    const el = vmEnsureDocsBadgeEl();
    if (!el) return;
    const count = Number((payload && payload.count) || 0);
    const items = (payload && payload.items) || [];
    if (!count) {
        el.style.display = 'none';
        el.removeAttribute('title');
        el.textContent = '0 hujjat muddati';
        return;
    }
    el.style.display = 'inline-flex';
    el.textContent = count + ' hujjat muddati!';
    el.title = items.map((a) => {
        const left = Number(a.left);
        const when = left < 0
            ? ("o'tgan " + Math.abs(left) + ' kun')
            : (left + ' kun');
        return String(a.car || '') + ' · ' + String(a.title || '') + ' · ' + when;
    }).join('\n');
    el.onclick = (e) => {
        e.preventDefault();
        vmDocsBadgeGo();
    };
    el.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            vmDocsBadgeGo();
        }
    };
}

async function vmRefreshDocsBadge() {
    const path = (location.pathname || '').replace(/\\/g, '/');
    if (/\/login(\.html)?$/.test(path)) return;
    let user = window.VM_USER;
    if (!user) {
        try { user = await vmMe(); } catch (e) { return; }
    }
    if (!vmCanViewOps(user)) return;
    try {
        const d = await vmApi('/api/office/fuel/docs-alerts', { noRedirect: true, timeoutMs: 12000 });
        vmPaintDocsBadge(d);
        window._vmDocsBadgeLast = d;
    } catch (e) {
        /* badge ixtiyoriy — xato chiqarmaymiz */
    }
}

function vmLoadDocsBadge() {
    const path = (location.pathname || '').replace(/\\/g, '/');
    if (/\/login(\.html)?$/.test(path)) return;
    if (window._vmDocsBadgeInit) return;
    window._vmDocsBadgeInit = true;
    const kick = () => { vmRefreshDocsBadge().catch(() => {}); };
    kick();
    // Sahifa chrome kech yuklansa
    setTimeout(kick, 800);
    setTimeout(kick, 2500);
    if (!window._vmDocsBadgeTimer) {
        window._vmDocsBadgeTimer = setInterval(kick, 5 * 60 * 1000);
    }
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') kick();
    });
}

function vmInitShellExtras() {
    vmInitHScroll();
    vmLoadSupportChat();
    vmLoadDocsBadge();
}

window.vmRefreshDocsBadge = vmRefreshDocsBadge;
window.vmPaintDocsBadge = vmPaintDocsBadge;

document.addEventListener('DOMContentLoaded', vmInitShellExtras);
if (document.readyState !== 'loading') vmInitShellExtras();

