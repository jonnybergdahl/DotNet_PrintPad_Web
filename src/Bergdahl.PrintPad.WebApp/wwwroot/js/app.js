// PrintPad: the folder tree, the folder page (topics, model previews, description, files), addresses,
// uploads, dialogs and toasts.
//
// Addresses: a folder is #/Folder/Sub (the bare address and #/ are the root folder); the other pages are
// #settings and #account. Every way of opening a folder (tree, breadcrumbs, search, back/forward)
// goes through the address, and navigateToUrl() shows what it points at.
// Loaded after shell.js, viewer.js and settings.js; search.js comes last.

// Send the user to the login page when the session is missing or has expired
const nativeFetch = window.fetch.bind(window);
window.fetch = async (...args) => {
    const response = await nativeFetch(...args);
    if (response.status === 401) {
        const returnUrl = location.pathname + location.search + location.hash;
        location.href = `/login.html?returnUrl=${encodeURIComponent(returnUrl)}`;
    }
    return response;
};

// ---------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------

function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }[s]));
}

// The { error } message of a failed API call, or the fallback
async function readError(res, fallback) {
    try {
        const data = await res.json();
        return data.error || fallback;
    } catch {
        return fallback;
    }
}

function formatSize(bytes) {
    if (bytes == null) return '';
    if (bytes < 1024) return `${bytes} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let value = bytes / 1024;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
    return `${value.toLocaleString(undefined, { maximumFractionDigits: value < 10 ? 1 : 0 })} ${units[unit]}`;
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
function formatDate(iso) {
    const date = new Date(iso);
    return isNaN(date) ? '' : dateFormat.format(date);
}

function extensionOf(name) {
    const dot = name.lastIndexOf('.');
    return dot > 0 ? name.substring(dot + 1).toLowerCase() : '';
}

// Icon and type label for the files table
const FILE_TYPES = {
    step: ['deployed_code', 'STEP model'], stp: ['deployed_code', 'STEP model'],
    sc: ['deployed_code', 'SolidCraft design'],
    f3d: ['design_services', 'Fusion design'], f3z: ['design_services', 'Fusion design'],
    stl: ['view_in_ar', 'STL mesh'], obj: ['view_in_ar', 'OBJ mesh'], '3mf': ['view_in_ar', '3MF project'],
    gcode: ['print', 'G-code'], bgcode: ['print', 'G-code'],
    pdf: ['picture_as_pdf', 'PDF'],
    png: ['image', 'Image'], jpg: ['image', 'Image'], jpeg: ['image', 'Image'], gif: ['image', 'Image'],
    webp: ['image', 'Image'], svg: ['image', 'Image'], bmp: ['image', 'Image'],
    md: ['article', 'Text'], txt: ['article', 'Text'],
    dxf: ['architecture', 'Drawing'], dwg: ['architecture', 'Drawing'],
    zip: ['folder_zip', 'Archive'], '7z': ['folder_zip', 'Archive'],
};

// Model files, as DesignLibrary.ModelKind sees them: shown in 3D and downloadable as STL and 3MF
const MODEL_EXTENSIONS = new Set(['step', 'stp', 'sc']);

// Files the server lets the browser show (FilesController.InlineTypes); the rest are only downloaded
const OPENS_IN_BROWSER = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'svg', 'pdf', 'txt', 'md', 'gcode']);

function fileType(name) {
    const ext = extensionOf(name);
    const [icon, label] = FILE_TYPES[ext] || ['draft', ext ? `${ext.toUpperCase()} file` : 'File'];
    return { icon, label };
}

function rawUrl(path, modified) {
    return `/api/files/raw?path=${encodeURIComponent(path)}` + (modified ? `&v=${encodeURIComponent(modified)}` : '');
}

function downloadUrl(path) {
    return `/api/files/download?path=${encodeURIComponent(path)}`;
}

function parentOf(path) {
    return path.includes('/') ? path.substring(0, path.lastIndexOf('/')) : '';
}

function lastSegment(path) {
    return path.split('/').pop();
}

// ---------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------

const APP_PAGE_HASHES = { '#settings': 'settings', '#account': 'account' };

function safeDecode(str) {
    try { return decodeURIComponent(str); } catch { return str; }
}

function folderHash(path) {
    return '#/' + (path ? path.split('/').map(encodeURIComponent).join('/') : '');
}

// Folder path in the address: '' for the root, null when the hash is something else (#settings, an anchor)
function pathFromHash(hash) {
    if (!hash || hash === '#' || hash === '#/') return '';
    if (!hash.startsWith('#/')) return null;
    return hash.substring(2).split('/').filter(Boolean).map(safeDecode).join('/');
}

function setUrl(hash, replace = false) {
    if (location.hash === hash) return;
    history[replace ? 'replaceState' : 'pushState'](null, '', hash);
}

function goToFolder(path, replace = false) {
    const hash = folderHash(path);
    if (location.hash === hash || (!location.hash && !path)) {
        openFolder(path);
    } else if (replace) {
        setUrl(hash, true);
        navigateToUrl();
    } else {
        location.hash = hash;
    }
}

// Shows what the address points at (back/forward, a clicked link, an address typed or opened from outside)
async function navigateToUrl() {
    const page = APP_PAGE_HASHES[location.hash];
    if (page) {
        await openAppPage(page);
        return;
    }
    const path = pathFromHash(location.hash);
    if (path === null) return; // an in-page anchor
    if (activePage === 'folder' && folder && folder.path === path && !folderError) return;
    if (!(await confirmLeaveEdit())) {
        // Staying put: put the address of the open folder back
        setUrl(activePage === 'folder' ? folderHash(currentFolderPath) : `#${activePage}`, true);
        return;
    }
    await openFolder(path);
}

window.addEventListener('hashchange', navigateToUrl);

async function openAppPage(name) {
    if (activePage === name) return;
    if (activePage === 'folder' && !(await confirmLeaveEdit())) {
        setUrl(folderHash(currentFolderPath), true);
        return;
    }
    setUrl(`#${name}`);
    showAppPage(name);
    renderMenu();
    if (name === 'settings') loadSettingsPage();
}

window.addEventListener('beforeunload', (e) => {
    if (hasUnsavedChanges()) e.preventDefault();
});

// ---------------------------------------------------------------------
// Toasts and dialogs
// ---------------------------------------------------------------------

function showToast(message, type = 'info', timeout = 5000) {
    const container = document.getElementById('toast-container');
    const icons = { success: 'check_circle', error: 'error', info: 'info', warning: 'warning' };
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
    toast.innerHTML = `<span class="icon toast-icon">${icons[type] || icons.info}</span><span class="toast-message"></span>` +
        '<button class="icon-button toast-close" type="button" aria-label="Close" title="Close"><span class="icon">close</span></button>';
    toast.querySelector('.toast-message').textContent = message;
    toast.querySelector('.toast-close').addEventListener('click', () => toast.remove());
    container.append(toast);
    if (timeout) setTimeout(() => toast.remove(), timeout);
    return toast;
}

const modalOverlay = document.getElementById('modal-overlay');
const modalTitle = document.getElementById('modal-title');
const modalMessage = document.getElementById('modal-message');
const modalInput = document.getElementById('modal-input');
const modalConfirmBtn = document.getElementById('modal-confirm-btn');
const modalCancelBtn = document.getElementById('modal-cancel-btn');
const modalCloseBtn = document.getElementById('modal-close-btn');

// Resolves to the entered text (with input), true (without), or null when cancelled.
// Options: input (default value, or undefined for no input), confirmLabel, cancelLabel, danger.
function showModal(title, message, { input, confirmLabel = 'OK', cancelLabel = 'Cancel', danger = false } = {}) {
    return new Promise((resolve) => {
        const returnFocus = document.activeElement;
        const withInput = input !== undefined;
        modalTitle.textContent = title;
        modalMessage.textContent = message;
        modalInput.hidden = !withInput;
        modalInput.value = withInput ? input : '';
        modalConfirmBtn.textContent = confirmLabel;
        modalCancelBtn.textContent = cancelLabel;
        modalConfirmBtn.classList.toggle('danger', danger);
        modalOverlay.classList.add('active');
        setTimeout(() => {
            if (withInput) {
                modalInput.focus();
                // Select the name without its extension, ready to type over
                const dot = modalInput.value.lastIndexOf('.');
                modalInput.setSelectionRange(0, dot > 0 ? dot : modalInput.value.length);
            } else {
                modalConfirmBtn.focus();
            }
        }, 50);

        const finish = (value) => {
            modalOverlay.classList.remove('active');
            modalConfirmBtn.removeEventListener('click', onConfirm);
            modalCancelBtn.removeEventListener('click', onCancel);
            modalCloseBtn.removeEventListener('click', onCancel);
            document.removeEventListener('keydown', onKey, true);
            returnFocus?.focus?.();
            resolve(value);
        };
        const onConfirm = () => finish(withInput ? modalInput.value : true);
        const onCancel = () => finish(null);
        const onKey = (e) => {
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); }
            else if (e.key === 'Enter' && (withInput ? e.target === modalInput : true)) { e.preventDefault(); onConfirm(); }
        };
        modalConfirmBtn.addEventListener('click', onConfirm);
        modalCancelBtn.addEventListener('click', onCancel);
        modalCloseBtn.addEventListener('click', onCancel);
        document.addEventListener('keydown', onKey, true);
    });
}

// ---------------------------------------------------------------------
// Folder tree (left menu)
// ---------------------------------------------------------------------

const menu = document.getElementById('menu');
let tree = null; // root FolderNode from /api/folders/tree
let treeError = null;
let allTopics = []; // [{ topic, count }]
let topicFilter = []; // active filter topics
let menuLoadSeq = 0;

async function loadMenu() {
    const seq = ++menuLoadSeq;
    try {
        const res = await fetch('/api/folders/tree');
        if (!res.ok) throw new Error(await readError(res, `HTTP ${res.status}`));
        const data = await res.json();
        if (seq !== menuLoadSeq) return;
        tree = data.root;
        treeError = data.error;
    } catch (err) {
        if (seq !== menuLoadSeq) return;
        tree = null;
        treeError = `Could not load the folders: ${err.message}`;
    }
    renderMenu();
}

async function loadTopicList() {
    try {
        const res = await fetch('/api/topics');
        if (!res.ok) return;
        allTopics = await res.json();
        if (!topicFilterPopover.hidden) renderTopicFilterList();
        if (!topicsEdit.hidden && document.activeElement === topicsInput) updateTopicSuggestions();
    } catch { /* the filter list is a convenience */ }
}

function getExpandedState() {
    try { return JSON.parse(localStorage.getItem('folderTreeExpanded') || '{}'); } catch { return {}; }
}

function setExpandedState(state) {
    try { localStorage.setItem('folderTreeExpanded', JSON.stringify(state)); } catch { /* not saved, fine */ }
}

function isExpanded(path) {
    return !!getExpandedState()[path];
}

function expandAncestors(path) {
    if (!path) return;
    const state = getExpandedState();
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) state[parts.slice(0, i).join('/')] = true;
    setExpandedState(state);
}

// The tree with only the folders that have every filter topic, plus the folders above them
function filterTree(node) {
    const children = node.children.map(filterTree).filter(Boolean);
    const matches = topicFilter.every(t => node.topics.includes(t));
    if (!matches && !children.length) return null;
    return { ...node, children, dimmed: !matches };
}

function renderMenuHeader() {
    const count = topicFilter.length;
    const rootSelected = activePage === 'folder' && currentFolderPath === '' && !!tree;
    const badge = count ? `<span class="tag-filter-badge">${count}</span>` : '';
    const header = `
    <div class="menu-header">
        <div id="root-dropzone" class="root-dropzone${rootSelected ? ' selected' : ''}" data-drop-path="">
            <a class="root-link" href="#/"${rootSelected ? ' aria-current="page"' : ''}>
                <span class="icon" aria-hidden="true">inventory_2</span><span class="node-name">${escapeHtml(tree?.name || 'Designs')}</span>
            </a>
        </div>
        <button type="button" id="topic-filter-btn" class="icon-button tag-filter-btn${count ? ' active' : ''}"
                title="Filter by topic" aria-label="Filter by topic" aria-haspopup="dialog" aria-controls="topic-filter-popover"
                aria-expanded="${!topicFilterPopover.hidden}">
            <span class="icon">filter_list</span>${badge}
        </button>
    </div>`;
    if (!count) return header;
    const chips = topicFilter.map(t =>
        `<button type="button" class="active-tag-chip" data-topic="${escapeHtml(t)}" title="Remove filter: ${escapeHtml(t)}">` +
        `<span>${escapeHtml(t)}</span><span class="icon" aria-hidden="true">close</span></button>`).join('');
    return header + `<div class="active-tag-filters" aria-label="Active topic filters">${chips}</div>`;
}

function renderTreeLevel(nodes, depth, forceOpen) {
    return `<ul class="tree-level" data-depth="${depth}"${depth === 0 ? ' role="tree"' : ' role="group"'}>` + nodes.map(node => {
        const hasChildren = node.children.length > 0;
        const expanded = hasChildren && (forceOpen || isExpanded(node.path));
        const selected = activePage === 'folder' && node.path === currentFolderPath;
        const icon = node.hasModels ? 'deployed_code' : (expanded ? 'folder_open' : 'folder');
        const caret = hasChildren
            ? `<button type="button" class="caret icon-button" data-toggle="${escapeHtml(node.path)}" aria-label="${expanded ? 'Collapse' : 'Expand'} ${escapeHtml(node.name)}" aria-expanded="${expanded}"><span class="icon">${expanded ? 'expand_more' : 'chevron_right'}</span></button>`
            : '<span class="caret-spacer"></span>';
        return `
        <li class="folder ${expanded ? 'expanded' : 'collapsed'}" data-path="${escapeHtml(node.path)}" draggable="true" role="treeitem"${hasChildren ? ` aria-expanded="${expanded}"` : ''}>
            <div class="menu-item${selected ? ' selected' : ''}${node.dimmed ? ' muted' : ''}" data-drop-path="${escapeHtml(node.path)}">
                ${caret}
                <a class="folder-name" href="${folderHash(node.path)}"${selected ? ' aria-current="page"' : ''} draggable="false">
                    <span class="icon tree-icon">${icon}</span><span class="node-name">${escapeHtml(node.name)}</span>
                </a>
            </div>
            ${expanded ? renderTreeLevel(node.children, depth + 1, forceOpen) : ''}
        </li>`;
    }).join('') + '</ul>';
}

function renderMenu() {
    const scrollTop = document.getElementById('menu-tree')?.scrollTop || 0;
    let body;
    if (!tree) {
        body = treeError
            ? `<p class="muted tree-empty">${escapeHtml(treeError)} <a href="#settings">Settings</a></p>`
            : '<p class="muted tree-empty">Loading…</p>';
    } else {
        const filtering = topicFilter.length > 0;
        const root = filtering ? filterTree(tree) : tree;
        const nodes = root ? root.children : [];
        body = nodes.length
            ? renderTreeLevel(nodes, 0, filtering)
            : `<p class="muted tree-empty">${filtering ? 'No folders have these topics.' : 'No folders yet.'}</p>`;
    }
    menu.innerHTML = renderMenuHeader() + `<div id="menu-tree" class="menu-tree">${body}</div>`;
    document.getElementById('menu-tree').scrollTop = scrollTop;
}

menu.addEventListener('click', (e) => {
    const caret = e.target.closest('[data-toggle]');
    if (caret) {
        const path = caret.getAttribute('data-toggle');
        const state = getExpandedState();
        state[path] = !isExpanded(path);
        setExpandedState(state);
        renderMenu();
        return;
    }
    if (e.target.closest('#topic-filter-btn')) {
        if (topicFilterPopover.hidden) openTopicFilterPopover(); else closeTopicFilterPopover();
        return;
    }
    const chip = e.target.closest('.active-tag-chip');
    if (chip) {
        toggleTopicFilter(chip.getAttribute('data-topic'));
        return;
    }
    // Opening a folder closes the drawer on phones; the link itself changes the address
    if (e.target.closest('a')) setNavOpen(false);
});

// ---------- Topic filter ----------

const topicFilterPopover = document.getElementById('topic-filter-popover');
const topicFilterInput = document.getElementById('topic-filter-input');
const topicFilterList = document.getElementById('topic-filter-list');

function setTopicFilter(topics) {
    topicFilter = Array.from(new Set(topics.map(t => t.trim().toLowerCase()).filter(Boolean)));
    for (const cb of topicFilterList.querySelectorAll('input[type="checkbox"]')) {
        cb.checked = topicFilter.includes(cb.getAttribute('data-topic'));
    }
    renderMenu();
    renderTopics();
}

function toggleTopicFilter(topic) {
    setTopicFilter(topicFilter.includes(topic) ? topicFilter.filter(t => t !== topic) : [...topicFilter, topic]);
}

function renderTopicFilterList() {
    if (!allTopics.length) {
        topicFilterList.innerHTML = '<li class="tag-filter-empty">No topics yet</li>';
        return;
    }
    topicFilterList.innerHTML = allTopics.map(({ topic, count }) => `
        <li data-name="${escapeHtml(topic)}">
            <label class="tag-filter-option">
                <input type="checkbox" data-topic="${escapeHtml(topic)}"${topicFilter.includes(topic) ? ' checked' : ''}>
                <span class="tag-filter-name">${escapeHtml(topic)}</span>
                <span class="tag-filter-count">${count}</span>
            </label>
        </li>`).join('');
    applyTopicFilterQuery();
}

function applyTopicFilterQuery() {
    const q = topicFilterInput.value.trim().toLowerCase();
    for (const li of topicFilterList.querySelectorAll('li[data-name]')) {
        li.hidden = !!q && !li.getAttribute('data-name').includes(q);
    }
}

function openTopicFilterPopover() {
    const btn = document.getElementById('topic-filter-btn');
    loadTopicList();
    renderTopicFilterList();
    topicFilterInput.value = '';
    const sidebarRect = document.getElementById('sidebar').getBoundingClientRect();
    topicFilterPopover.style.top = `${btn.getBoundingClientRect().bottom - sidebarRect.top + 4}px`;
    topicFilterPopover.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    topicFilterInput.focus();
    window.addEventListener('click', onTopicFilterOutsideClick, { capture: true });
    window.addEventListener('keydown', onTopicFilterKeydown);
}

function closeTopicFilterPopover() {
    if (topicFilterPopover.hidden) return;
    topicFilterPopover.hidden = true;
    document.getElementById('topic-filter-btn')?.setAttribute('aria-expanded', 'false');
    window.removeEventListener('click', onTopicFilterOutsideClick, { capture: true });
    window.removeEventListener('keydown', onTopicFilterKeydown);
}

function onTopicFilterOutsideClick(e) {
    if (!e.target.closest('#topic-filter-popover') && !e.target.closest('#topic-filter-btn')) closeTopicFilterPopover();
}

function onTopicFilterKeydown(e) {
    if (e.key === 'Escape') {
        closeTopicFilterPopover();
        document.getElementById('topic-filter-btn')?.focus();
    }
}

topicFilterInput.addEventListener('input', applyTopicFilterQuery);
topicFilterInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const first = topicFilterList.querySelector('li[data-name]:not([hidden]) input[type="checkbox"]');
    if (first) toggleTopicFilter(first.getAttribute('data-topic'));
});
topicFilterList.addEventListener('change', (e) => {
    const cb = e.target.closest('input[type="checkbox"]');
    if (cb) toggleTopicFilter(cb.getAttribute('data-topic'));
});
document.getElementById('topic-filter-clear').addEventListener('click', () => setTopicFilter([]));

// ---------- Drag and drop: move folders in the tree ----------

const FOLDER_DRAG_TYPE = 'application/x-printpad-folder';
let dragSourcePath = null;

function canDropOn(destination) {
    if (dragSourcePath === null || destination === null) return false;
    if (destination === dragSourcePath || destination.startsWith(dragSourcePath + '/')) return false;
    return parentOf(dragSourcePath) !== destination;
}

function clearDropHighlight() {
    for (const el of menu.querySelectorAll('.drag-over')) el.classList.remove('drag-over');
}

menu.addEventListener('dragstart', (e) => {
    const li = e.target.closest('li[data-path]');
    if (!li || isEditMode) { e.preventDefault(); return; }
    dragSourcePath = li.getAttribute('data-path');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData(FOLDER_DRAG_TYPE, dragSourcePath);
    e.dataTransfer.setData('text/plain', dragSourcePath);
});

menu.addEventListener('dragend', () => {
    dragSourcePath = null;
    clearDropHighlight();
});

menu.addEventListener('dragover', (e) => {
    if (dragSourcePath === null) return;
    const target = e.target.closest('[data-drop-path]');
    clearDropHighlight();
    if (!target || !canDropOn(target.getAttribute('data-drop-path'))) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    target.classList.add('drag-over');
});

menu.addEventListener('drop', async (e) => {
    const target = e.target.closest('[data-drop-path]');
    const source = dragSourcePath;
    dragSourcePath = null;
    clearDropHighlight();
    if (source === null || !target) return;
    const destination = target.getAttribute('data-drop-path');
    if (!canDropOnPath(source, destination)) return;
    e.preventDefault();
    e.stopPropagation();
    try {
        const res = await fetch('/api/folders/move', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: source, destination })
        });
        if (!res.ok) {
            showToast(await readError(res, 'Could not move the folder'), 'error');
            return;
        }
        const { path: newPath } = await res.json();
        expandAncestors(newPath);
        showToast(`Moved ${lastSegment(source)} to ${destination ? lastSegment(destination) : tree?.name || 'the root folder'}`, 'success');
        await afterFolderChanged(source, newPath);
    } catch {
        showToast('Could not move the folder', 'error');
    }
});

function canDropOnPath(source, destination) {
    if (destination === source || destination.startsWith(source + '/')) return false;
    return parentOf(source) !== destination;
}

// After a folder was renamed or moved: follow it if it (or a folder inside it) is open
async function afterFolderChanged(oldPath, newPath) {
    await loadMenu();
    if (currentFolderPath === oldPath || currentFolderPath.startsWith(oldPath + '/')) {
        goToFolder(newPath + currentFolderPath.substring(oldPath.length), true);
    } else if (currentFolderPath === parentOf(oldPath) || currentFolderPath === parentOf(newPath)) {
        await reloadFolder();
    }
}

// ---------------------------------------------------------------------
// Folder page
// ---------------------------------------------------------------------

const folderTitle = document.getElementById('folder-title');
const breadcrumbsEl = document.getElementById('breadcrumbs');
const folderErrorEl = document.getElementById('folder-error');
const folderBody = document.getElementById('folder-body');
const folderToolbar = document.getElementById('folder-toolbar');
const folderMenu = document.getElementById('folder-menu');

let folder = null; // FolderDetails of the open folder
let folderError = null;
let currentFolderPath = '';
let folderLoadSeq = 0;

async function openFolder(path) {
    const seq = ++folderLoadSeq;
    currentFolderPath = path;
    if (activePage !== 'folder') showAppPage('folder');
    expandAncestors(path);
    renderMenu();
    try {
        const res = await fetch(`/api/folders?path=${encodeURIComponent(path)}`);
        if (seq !== folderLoadSeq) return;
        if (!res.ok) {
            showFolderError(await readError(res, `Could not open the folder (${res.status})`), res.status);
            return;
        }
        const data = await res.json();
        if (seq !== folderLoadSeq) return;
        // Another folder starts at the top; reloading the same one keeps the scroll position
        if (folder?.path !== data.path) document.getElementById('main').scrollTop = 0;
        folder = data;
        folderError = null;
        renderFolder();
    } catch {
        if (seq === folderLoadSeq) showFolderError('Could not reach the server.');
    }
}

async function reloadFolder() {
    if (activePage === 'folder') await openFolder(currentFolderPath);
}

function showFolderError(message, status) {
    folder = null;
    folderError = message;
    ModelViewer.disposeAll();
    folderTitle.textContent = status === 404 && currentFolderPath ? lastSegment(currentFolderPath) : (tree?.name || 'PrintPad');
    renderBreadcrumbs(currentFolderPath);
    setAppTitle(folderTitle.textContent);
    folderBody.hidden = true;
    folderToolbar.hidden = true;
    const rootMissing = /root folder/i.test(message);
    folderErrorEl.innerHTML = `<p>${escapeHtml(message)}</p>` +
        (rootMissing ? '<p><a href="#settings">Open Settings</a></p>' : '<p><a href="#/">Go to the root folder</a></p>');
    folderErrorEl.hidden = false;
}

function renderBreadcrumbs(path) {
    breadcrumbsEl.innerHTML = '';
    if (!path) return;
    const parts = path.split('/');
    const crumbs = [['', tree?.name || 'Designs']];
    for (let i = 0; i < parts.length - 1; i++) crumbs.push([parts.slice(0, i + 1).join('/'), parts[i]]);
    crumbs.forEach(([crumbPath, name], i) => {
        if (i > 0) {
            const sep = document.createElement('span');
            sep.className = 'icon sep';
            sep.setAttribute('aria-hidden', 'true');
            sep.textContent = 'chevron_right';
            breadcrumbsEl.append(sep);
        }
        const link = document.createElement('a');
        link.href = folderHash(crumbPath);
        link.textContent = name;
        breadcrumbsEl.append(link);
    });
}

function renderFolder() {
    folderErrorEl.hidden = true;
    folderBody.hidden = false;
    folderToolbar.hidden = false;
    folderTitle.textContent = folder.name;
    setAppTitle(folder.name);
    renderBreadcrumbs(folder.path);
    folderMenu.hidden = folder.path === '';
    closeTopicsEdit();
    renderTopics();
    renderModels();
    renderDescription();
    renderFiles();
}

// ---------- Topics ----------

const topicsView = document.getElementById('topics-view');
const topicsEdit = document.getElementById('topics-edit');
const topicsInput = document.getElementById('topics-input');

function renderTopics() {
    if (!folder) return;
    const chips = folder.topics.map(t =>
        `<button type="button" class="topic-chip${topicFilter.includes(t) ? ' selected' : ''}" data-topic="${escapeHtml(t)}" ` +
        `title="${topicFilter.includes(t) ? 'Stop filtering by' : 'Show only folders with'} ${escapeHtml(t)}" aria-pressed="${topicFilter.includes(t)}">${escapeHtml(t)}</button>`).join('');
    topicsView.innerHTML = (chips || '<span class="muted topics-empty">No topics</span>') +
        '<button type="button" class="icon-button" id="topics-edit-btn" aria-label="Edit topics" title="Edit topics"><span class="icon">edit</span></button>';
}

topicsView.addEventListener('click', (e) => {
    const chip = e.target.closest('.topic-chip');
    if (chip) {
        toggleTopicFilter(chip.getAttribute('data-topic'));
        return;
    }
    if (e.target.closest('#topics-edit-btn')) openTopicsEdit();
});

function openTopicsEdit() {
    loadTopicList();
    topicsInput.value = folder.topics.length ? folder.topics.join(', ') + ', ' : '';
    topicsView.hidden = true;
    topicsEdit.hidden = false;
    topicsInput.focus();
    topicsInput.setSelectionRange(topicsInput.value.length, topicsInput.value.length);
    updateTopicSuggestions();
}

function closeTopicsEdit() {
    closeTopicSuggestions();
    topicsEdit.hidden = true;
    topicsView.hidden = false;
}

document.getElementById('topics-cancel').addEventListener('click', () => {
    closeTopicsEdit();
    document.getElementById('topics-edit-btn')?.focus();
});

// Suggestions: the existing topics that start with the topic at the cursor, then those that contain it,
// each most used first, leaving out the ones already in the field. An empty topic (after a comma)
// lists them all, alphabetically.

const topicSuggestions = document.getElementById('topic-suggestions');
let topicSuggestionItems = [];
let topicSuggestionSelected = -1;

// The topic the cursor is in: its start and end in the field, and its text
function currentTopicToken() {
    const value = topicsInput.value;
    const cursor = topicsInput.selectionStart ?? value.length;
    const start = value.lastIndexOf(',', cursor - 1) + 1;
    const comma = value.indexOf(',', cursor);
    const end = comma < 0 ? value.length : comma;
    return { start, end, text: value.slice(start, end).trim().toLowerCase() };
}

function updateTopicSuggestions() {
    const token = currentTopicToken();
    const value = topicsInput.value;
    const others = new Set((value.slice(0, token.start) + ',' + value.slice(token.end)).split(',')
        .map(t => t.trim().toLowerCase()).filter(Boolean));
    const q = token.text;
    const candidates = allTopics.filter(t => !others.has(t.topic));
    if (q) candidates.sort((a, b) => b.count - a.count || a.topic.localeCompare(b.topic));
    const starts = candidates.filter(t => t.topic.startsWith(q));
    const contains = q ? candidates.filter(t => !t.topic.startsWith(q) && t.topic.includes(q)) : [];
    topicSuggestionItems = [...starts, ...contains];
    // Nothing more to suggest when the topic typed is the only match
    if (topicSuggestionItems.length === 1 && topicSuggestionItems[0].topic === q) topicSuggestionItems = [];
    if (!topicSuggestionItems.length) {
        closeTopicSuggestions();
        return;
    }
    topicSuggestionSelected = q ? 0 : -1;
    topicSuggestions.innerHTML = topicSuggestionItems.map((t, i) =>
        `<li class="search-result" id="topic-suggestion-${i}" role="option" data-index="${i}">` +
        `<span class="icon">sell</span><span class="topic-suggestion-name">${escapeHtml(t.topic)}</span>` +
        `<small class="topic-suggestion-count">${t.count}</small></li>`).join('');
    topicSuggestions.hidden = false;
    topicsInput.setAttribute('aria-expanded', 'true');
    highlightTopicSuggestion();
}

function highlightTopicSuggestion() {
    topicSuggestions.querySelectorAll('.search-result').forEach((li, i) => {
        li.setAttribute('aria-selected', String(i === topicSuggestionSelected));
        if (i === topicSuggestionSelected) li.scrollIntoView({ block: 'nearest' });
    });
    if (topicSuggestionSelected >= 0) topicsInput.setAttribute('aria-activedescendant', `topic-suggestion-${topicSuggestionSelected}`);
    else topicsInput.removeAttribute('aria-activedescendant');
}

function closeTopicSuggestions() {
    topicSuggestionItems = [];
    topicSuggestionSelected = -1;
    topicSuggestions.hidden = true;
    topicSuggestions.replaceChildren();
    topicsInput.setAttribute('aria-expanded', 'false');
    topicsInput.removeAttribute('aria-activedescendant');
}

// Puts the topic in place of the one at the cursor, followed by ", " for the next one
function acceptTopicSuggestion(index) {
    const item = topicSuggestionItems[index];
    if (!item) return;
    const token = currentTopicToken();
    const value = topicsInput.value;
    const before = value.slice(0, token.start).replace(/\s*$/, '');
    const after = value.slice(token.end).replace(/^,?\s*/, '');
    const head = (before ? before + ' ' : '') + item.topic + ', ';
    topicsInput.value = head + after;
    topicsInput.setSelectionRange(head.length, head.length);
    topicsInput.focus();
    updateTopicSuggestions();
}

topicSuggestions.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the field
topicSuggestions.addEventListener('click', (e) => {
    const li = e.target.closest('[data-index]');
    if (li) acceptTopicSuggestion(Number(li.getAttribute('data-index')));
});

topicsInput.addEventListener('input', updateTopicSuggestions);
topicsInput.addEventListener('focus', updateTopicSuggestions);
topicsInput.addEventListener('click', updateTopicSuggestions);
topicsInput.addEventListener('blur', closeTopicSuggestions);

topicsInput.addEventListener('keydown', (e) => {
    const open = !topicSuggestions.hidden;
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.altKey) {
        e.preventDefault();
        if (!open) {
            updateTopicSuggestions();
            return;
        }
        const n = topicSuggestionItems.length;
        topicSuggestionSelected = e.key === 'ArrowDown'
            ? (topicSuggestionSelected + 1) % n
            : (topicSuggestionSelected <= 0 ? n - 1 : topicSuggestionSelected - 1);
        highlightTopicSuggestion();
    } else if ((e.key === 'Enter' || (e.key === 'Tab' && !e.shiftKey)) && open && topicSuggestionSelected >= 0) {
        e.preventDefault();
        acceptTopicSuggestion(topicSuggestionSelected);
    } else if (e.key === 'Escape') {
        e.preventDefault();
        if (open) {
            closeTopicSuggestions();
            return;
        }
        closeTopicsEdit();
        document.getElementById('topics-edit-btn')?.focus();
    }
});

// Arrow keys and Home/End move the cursor to another topic
topicsInput.addEventListener('keyup', (e) => {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) updateTopicSuggestions();
});

topicsEdit.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
        const res = await fetch(`/api/folders/topics?path=${encodeURIComponent(folder.path)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ topics: topicsInput.value.split(',') })
        });
        if (!res.ok) {
            showToast(await readError(res, 'Could not save the topics'), 'error');
            return;
        }
        folder.topics = (await res.json()).topics;
        closeTopicsEdit();
        renderTopics();
        document.getElementById('topics-edit-btn')?.focus();
        loadMenu();
        loadTopicList();
    } catch {
        showToast('Could not save the topics', 'error');
    }
});

// ---------- Model previews ----------

const modelsCard = document.getElementById('models-card');
const modelGrid = document.getElementById('model-grid');

// The mesh formats (stl, 3mf) the server can make from models; none when it has no solidcraft-cli
let exportFormats = [];
// The mesh quality setting, for the STL and 3MF files the page makes itself
let meshQuality = 'standard';

async function loadExportFormats() {
    let formats = [];
    try {
        const res = await fetch('/api/files/export-formats');
        if (res.ok) {
            const data = await res.json();
            formats = data.formats;
            meshQuality = data.meshQuality || 'standard';
        }
    } catch {
        // Downloads of the files themselves still work
    }
    const changed = formats.join() !== exportFormats.join();
    exportFormats = formats;
    if (changed && folder) {
        renderModels();
        renderFiles();
    }
}

// Whether the page makes the model's STL and 3MF files itself: STEP files, when the server has no solidcraft-cli
function exportsInBrowser(model) {
    return exportFormats.length === 0 && ['step', 'stp'].includes(extensionOf(model.name));
}

/**
 * The download button of a model: a link to the file, or a menu with the file itself and the mesh formats, made by
 * the server when it can, else by the page for STEP files.
 */
function modelDownloadControl(model, menuClass = '') {
    const formats = exportsInBrowser(model) ? ModelViewer.EXPORT_FORMATS : exportFormats;
    if (formats.length === 0) {
        const link = document.createElement('a');
        link.className = 'icon-button';
        link.href = downloadUrl(model.path);
        link.setAttribute('aria-label', `Download ${model.name}`);
        link.title = 'Download';
        link.innerHTML = '<span class="icon">download</span>';
        return link;
    }
    const dropdown = document.createElement('div');
    dropdown.className = `dropdown ${menuClass}`.trim();
    dropdown.setAttribute('data-dropdown', '');
    const ext = extensionOf(model.name);
    dropdown.innerHTML = `
        <button class="icon-button" type="button" data-dropdown-toggle aria-haspopup="menu" aria-expanded="false" aria-label="Download ${escapeHtml(model.name)}" title="Download">
            <span class="icon">download</span>
        </button>
        <div class="dropdown-menu" role="menu" hidden>
            <a class="dropdown-item" href="${downloadUrl(model.path)}" role="menuitem"><span class="icon">download</span>Original (.${escapeHtml(ext)})</a>
            ${formats.map(f => `<button class="dropdown-item" type="button" role="menuitem" data-export="${f}"><span class="icon">view_in_ar</span>${f.toUpperCase()} (.${f})</button>`).join('')}
        </div>`;
    dropdown.addEventListener('click', (e) => {
        const item = e.target.closest('[data-export]');
        if (item) downloadExport(model, item.dataset.export);
    });
    return dropdown;
}

/** Downloads a model converted to a mesh format. Making it can take a while, so it says so until the download starts. */
async function downloadExport(model, format) {
    const name = model.name.replace(/\.[^.]+$/, '') + '.' + format;
    const making = showToast(`Making ${name}…`, 'info', 0);
    try {
        let blob;
        if (exportsInBrowser(model)) {
            try {
                blob = await ModelViewer.exportStep(rawUrl(model.path, model.modified), format, name.replace(/\.[^.]+$/, ''), meshQuality);
            } catch (err) {
                showToast(err.message || `Could not make ${name}`, 'error');
                return;
            }
        } else {
            const res = await fetch(`/api/files/export?path=${encodeURIComponent(model.path)}&format=${format}`);
            if (!res.ok) {
                showToast(await readError(res, `Could not make ${name}`), 'error');
                return;
            }
            blob = await res.blob();
        }
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = name;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch {
        showToast(`Could not make ${name}`, 'error');
    } finally {
        making.remove();
    }
}

function renderModels() {
    ModelViewer.disposeAll();
    modelGrid.innerHTML = '';
    modelsCard.hidden = folder.models.length === 0;
    for (const model of folder.models) {
        const isStep = model.kind === 'step';
        const card = document.createElement('article');
        card.className = 'model-card';
        card.innerHTML = `
            <div class="model-stage"></div>
            <div class="model-footer">
                <div class="model-name">
                    <span title="${escapeHtml(model.name)}">${escapeHtml(model.name)}</span>
                    <small>${isStep ? 'STEP' : 'SolidCraft'} · ${formatSize(model.size)}</small>
                </div>
                <button type="button" class="icon-button" data-expand aria-label="Open ${escapeHtml(model.name)} in a large view" title="Large view"><span class="icon">open_in_full</span></button>
            </div>`;
        card.querySelector('.model-footer').append(modelDownloadControl(model, 'dropup'));
        const stage = card.querySelector('.model-stage');
        const fileUrl = rawUrl(model.path, model.modified);
        const meshUrl = `/api/files/model?path=${encodeURIComponent(model.path)}&v=${encodeURIComponent(model.modified)}`;
        const thumbnailUrl = `/api/files/thumbnail?path=${encodeURIComponent(model.path)}&v=${encodeURIComponent(model.modified)}`;
        if (isStep) {
            ModelViewer.create(stage, fileUrl);
        } else {
            // A SolidCraft file in 3D when the server can convert it (solidcraft-cli is set up), else its thumbnail
            ModelViewer.create(stage, meshUrl, { format: 'glb', onError: () => showThumbnail(stage, thumbnailUrl, model.name) });
        }
        card.querySelector('[data-expand]').addEventListener('click', () => ModelViewer.openModal({
            title: model.name,
            kind: isStep ? 'step' : 'sc',
            url: isStep ? fileUrl : meshUrl,
            imageUrl: thumbnailUrl,
            download: modelDownloadControl(model),
        }));
        modelGrid.append(card);
    }
}

function showThumbnail(stage, thumbnailUrl, name) {
    const img = document.createElement('img');
    img.src = thumbnailUrl;
    img.alt = `Thumbnail of ${name}`;
    img.addEventListener('error', () => {
        img.remove();
        stage.innerHTML = '<div class="model-status"><span class="icon">image_not_supported</span><span>No thumbnail in this file</span></div>';
    });
    stage.append(img);
}

// ---------- Description (description.md) ----------

const descriptionCard = document.getElementById('description-card');
const descriptionView = document.getElementById('description-view');
const descriptionEdit = document.getElementById('description-edit');
const btnEdit = document.getElementById('btn-edit');
const btnSave = document.getElementById('btn-save');
const btnCancel = document.getElementById('btn-cancel');

let viewer = null;
let editor = null;
let isEditMode = false;
let originalMarkdown = '';

const prefersDarkQuery = window.matchMedia('(prefers-color-scheme: dark)');
function getEffectiveTheme() {
    const explicit = document.documentElement.getAttribute('data-theme');
    if (explicit === 'dark' || explicit === 'light') return explicit;
    return prefersDarkQuery.matches ? 'dark' : 'light';
}

// Relative links and images in a description point at files in the folder (or at other folders).
// "/x" starts at the root folder. Links to files open them, links without an extension open the folder.
function resolveDescriptionLink(href, isImage) {
    if (!href || /^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(href)) return href;
    const [, target] = href.match(/^([^?#]*)(.*)$/);
    const segments = target.startsWith('/') ? [] : (currentFolderPath ? currentFolderPath.split('/') : []);
    for (const part of target.split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') segments.pop(); else segments.push(safeDecode(part));
    }
    const path = segments.join('/');
    const isFile = isImage || (/\.[^/.]+$/.test(segments[segments.length - 1] || '') && !target.endsWith('/'));
    return isFile ? rawUrl(path) : folderHash(path);
}

const descriptionRenderer = {
    link(node, { entering, origin }) {
        const result = origin();
        if (entering) {
            const href = resolveDescriptionLink(node.destination, false);
            if (href !== node.destination) result.attributes.href = href;
            // Files open in a new tab, so the folder page stays put
            if (href && href.startsWith('/api/files/')) result.attributes.target = '_blank';
        }
        return result;
    },
    image(node, { origin }) {
        const result = origin();
        const src = resolveDescriptionLink(node.destination, true);
        if (src !== node.destination) result.attributes.src = src;
        return result;
    },
};

function createViewer(markdown) {
    descriptionView.classList.remove('toastui-editor-dark', 'toastui-editor-default');
    descriptionView.innerHTML = '';
    viewer = toastui.Editor.factory({
        el: descriptionView,
        viewer: true,
        initialValue: markdown,
        theme: getEffectiveTheme() === 'dark' ? 'dark' : 'default',
        customHTMLRenderer: descriptionRenderer,
    });
}

function renderDescription() {
    if (isEditMode) cancelEdit();
    viewer?.destroy?.();
    viewer = null;
    const markdown = folder.description;
    if (markdown && markdown.trim()) {
        createViewer(markdown);
    } else {
        descriptionView.classList.remove('toastui-editor-dark', 'toastui-editor-default');
        descriptionView.innerHTML = '<p class="muted description-empty">No description yet. Select Edit to write one.</p>';
    }
    updateDescriptionButtons();
}

function updateDescriptionButtons() {
    btnEdit.hidden = isEditMode;
    btnSave.hidden = !isEditMode;
    btnCancel.hidden = !isEditMode;
    descriptionCard.classList.toggle('editing', isEditMode);
}

function hasUnsavedChanges() {
    return isEditMode && !!editor && editor.getMarkdown() !== originalMarkdown;
}

function uniqueImageName(blob) {
    const name = blob.name && blob.name !== 'image.png' && blob.name !== 'blob' ? blob.name : null;
    if (name) return name;
    const ext = (blob.type && blob.type.split('/')[1]) || 'png';
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').replace(/\..*$/, '');
    return `image-${stamp}.${ext.replace('jpeg', 'jpg')}`;
}

function createEditor(markdown) {
    // Toast UI sets the height on its own element, so it gets one inside the fixed-height container
    descriptionEdit.replaceChildren();
    const host = document.createElement('div');
    host.className = 'description-editor';
    descriptionEdit.append(host);
    return new toastui.Editor({
        el: host,
        initialEditType: 'markdown',
        previewStyle: window.innerWidth > 900 ? 'vertical' : 'tab',
        height: '100%',
        initialValue: markdown,
        theme: getEffectiveTheme() === 'dark' ? 'dark' : 'default',
        customHTMLRenderer: descriptionRenderer,
        usageStatistics: false,
        hooks: {
            // Pasted or dropped images are stored in the folder and linked by name
            addImageBlobHook: async (blob, callback) => {
                const name = uniqueImageName(blob);
                const form = new FormData();
                form.append('files', blob, name);
                try {
                    const res = await fetch(`/api/files/upload?folder=${encodeURIComponent(currentFolderPath)}`, { method: 'POST', body: form });
                    if (!res.ok) {
                        showToast(await readError(res, 'Could not upload the image'), 'error');
                        return;
                    }
                    callback(encodeURI(name), name.replace(/\.[^.]+$/, ''));
                    filesChangedWhileEditing = true;
                } catch {
                    showToast('Could not upload the image', 'error');
                }
            },
        },
    });
}

let filesChangedWhileEditing = false;

btnEdit.addEventListener('click', () => {
    if (!folder) return;
    originalMarkdown = folder.description || '';
    descriptionView.hidden = true;
    descriptionEdit.hidden = false;
    isEditMode = true;
    filesChangedWhileEditing = false;
    editor = createEditor(originalMarkdown);
    updateDescriptionButtons();
    editor.focus();
});

function cancelEdit() {
    editor?.destroy();
    editor = null;
    descriptionEdit.replaceChildren();
    descriptionEdit.hidden = true;
    descriptionView.hidden = false;
    isEditMode = false;
    updateDescriptionButtons();
    if (filesChangedWhileEditing) {
        filesChangedWhileEditing = false;
        reloadFolder();
    }
}

btnCancel.addEventListener('click', async () => {
    if (hasUnsavedChanges()) {
        const discard = await showModal('Discard changes?', 'Your changes to the description will be lost.', { confirmLabel: 'Discard', danger: true });
        if (discard !== true) return;
    }
    cancelEdit();
});

// true when saved
async function saveDescription() {
    if (!editor) return true;
    const markdown = editor.getMarkdown();
    try {
        const res = await fetch(`/api/folders/description?path=${encodeURIComponent(currentFolderPath)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
            body: markdown
        });
        if (!res.ok) {
            showToast(await readError(res, 'Could not save the description'), 'error');
            return false;
        }
        folder.description = markdown;
        originalMarkdown = markdown;
        return true;
    } catch {
        showToast('Could not save the description', 'error');
        return false;
    }
}

btnSave.addEventListener('click', async () => {
    btnSave.disabled = true;
    try {
        if (!(await saveDescription())) return;
        const reload = filesChangedWhileEditing;
        filesChangedWhileEditing = false;
        cancelEdit();
        if (reload) await reloadFolder(); else renderDescription();
        showToast('Description saved', 'success');
    } finally {
        btnSave.disabled = false;
    }
});

// Ctrl/⌘ S saves while editing
document.addEventListener('keydown', (e) => {
    if (isEditMode && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        btnSave.click();
    }
});

// Saves or drops the edit in progress before leaving it; false when the user chose to stay
async function confirmLeaveEdit() {
    if (!isEditMode) return true;
    if (hasUnsavedChanges()) {
        const save = await showModal('Unsaved changes', 'Save your changes to the description?', { confirmLabel: 'Save', cancelLabel: 'Stay' });
        if (save !== true) return false;
        if (!(await saveDescription())) return false;
    }
    cancelEdit();
    return true;
}

// The Toast UI viewer and editor take their theme as an option, so they are recreated when it changes
let toastTheme = getEffectiveTheme();
function onThemeChange() {
    const theme = getEffectiveTheme();
    if (theme === toastTheme) return;
    toastTheme = theme;
    if (viewer && folder) {
        viewer.destroy();
        createViewer(folder.description || '');
    }
    if (isEditMode && editor) {
        const markdown = editor.getMarkdown();
        editor.destroy();
        editor = createEditor(markdown);
    }
}
new MutationObserver(onThemeChange).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
prefersDarkQuery.addEventListener('change', onThemeChange);

// ---------- Files table ----------

const filesBody = document.getElementById('files-body');
const filesEmpty = document.getElementById('files-empty');
const filesCount = document.getElementById('files-count');

function renderFiles() {
    const rows = [];
    for (const file of folder.files) {
        const type = fileType(file.name);
        // Files the browser can show open in a new tab; the others only have the download button
        const name = `<span class="icon">${type.icon}</span><span>${escapeHtml(file.name)}</span>`;
        const nameCell = OPENS_IN_BROWSER.has(extensionOf(file.name))
            ? `<a class="file-name" href="${rawUrl(file.path, file.modified)}" target="_blank" rel="noopener">${name}</a>`
            : `<span class="file-name">${name}</span>`;
        rows.push(`
        <tr data-path="${escapeHtml(file.path)}" data-name="${escapeHtml(file.name)}">
            <td>${nameCell}</td>
            <td class="col-type">${escapeHtml(type.label)}</td>
            <td class="num">${formatSize(file.size)}</td>
            <td class="col-modified">${escapeHtml(formatDate(file.modified))}</td>
            <td class="col-actions"><span class="row-actions">
                ${MODEL_EXTENSIONS.has(extensionOf(file.name))
                    ? '<span data-download-slot></span>'
                    : `<a class="icon-button" href="${downloadUrl(file.path)}" aria-label="Download ${escapeHtml(file.name)}" title="Download"><span class="icon">download</span></a>`}
                <button type="button" class="icon-button" data-action="rename" aria-label="Rename ${escapeHtml(file.name)}" title="Rename"><span class="icon">drive_file_rename_outline</span></button>
                <button type="button" class="icon-button danger" data-action="delete" aria-label="Delete ${escapeHtml(file.name)}" title="Delete"><span class="icon">delete</span></button>
            </span></td>
        </tr>`);
    }
    filesBody.innerHTML = rows.join('');
    // Model files get the same download menu as their cards (the file itself, STL and 3MF)
    for (const slot of filesBody.querySelectorAll('[data-download-slot]')) {
        const { path, name } = slot.closest('tr').dataset;
        slot.replaceWith(modelDownloadControl(folder.models.find(m => m.path === path) || { path, name }));
    }
    filesBody.closest('.table-wrap').hidden = rows.length === 0;
    filesEmpty.hidden = rows.length > 0;
    const count = folder.files.length;
    filesCount.textContent = count ? `${count} ${count === 1 ? 'file' : 'files'}` : '';
}

filesBody.addEventListener('click', async (e) => {
    const button = e.target.closest('button[data-action]');
    if (!button) return;
    const row = button.closest('tr');
    const { path, name } = row.dataset;
    if (button.dataset.action === 'rename') await renameFile(path);
    else await deleteFile(path, name);
});

async function renameFile(path) {
    const oldName = lastSegment(path);
    const name = await showModal('Rename file', 'New name', { input: oldName, confirmLabel: 'Rename' });
    if (!name || name.trim() === oldName) return;
    try {
        const res = await fetch('/api/files/rename', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path, name })
        });
        if (!res.ok) {
            showToast(await readError(res, 'Could not rename the file'), 'error');
            return;
        }
        await reloadFolder();
        loadMenu(); // the folder's model icon may change
    } catch {
        showToast('Could not rename the file', 'error');
    }
}

async function deleteFile(path, name) {
    const ok = await showModal('Delete file', `Delete ${name}? This can't be undone.`, { confirmLabel: 'Delete', danger: true });
    if (ok !== true) return;
    try {
        const res = await fetch(`/api/files?path=${encodeURIComponent(path)}`, { method: 'DELETE' });
        if (!res.ok) {
            showToast(await readError(res, 'Could not delete the file'), 'error');
            return;
        }
        showToast(`Deleted ${name}`, 'success');
        await reloadFolder();
        loadMenu();
    } catch {
        showToast('Could not delete the file', 'error');
    }
}

// ---------- Folder actions ----------

function findNode(node, path) {
    if (!node) return null;
    if (node.path === path) return node;
    for (const child of node.children) {
        if (path === child.path || path.startsWith(child.path + '/')) return findNode(child, path);
    }
    return null;
}

document.getElementById('btn-new-folder').addEventListener('click', async () => {
    const name = await showModal('New folder', `Name of the new folder in ${folder?.name || 'this folder'}`, { input: '', confirmLabel: 'Create' });
    if (!name || !name.trim()) return;
    try {
        const res = await fetch('/api/folders', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ parent: currentFolderPath, name })
        });
        if (!res.ok) {
            showToast(await readError(res, 'Could not create the folder'), 'error');
            return;
        }
        const { path } = await res.json();
        await loadMenu();
        goToFolder(path);
    } catch {
        showToast('Could not create the folder', 'error');
    }
});

async function renameFolder(path) {
    const oldName = lastSegment(path);
    const name = await showModal('Rename folder', 'New name', { input: oldName, confirmLabel: 'Rename' });
    if (!name || name.trim() === oldName) return;
    try {
        const res = await fetch('/api/folders/rename', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path, name })
        });
        if (!res.ok) {
            showToast(await readError(res, 'Could not rename the folder'), 'error');
            return;
        }
        const { path: newPath } = await res.json();
        const state = getExpandedState();
        if (state[path]) { state[newPath] = true; delete state[path]; setExpandedState(state); }
        await afterFolderChanged(path, newPath);
    } catch {
        showToast('Could not rename the folder', 'error');
    }
}

async function deleteFolder(path) {
    const node = findNode(tree, path);
    const name = lastSegment(path);
    let message = `Delete the folder ${name}`;
    let details = '';
    try {
        const res = await fetch(`/api/folders?path=${encodeURIComponent(path)}`);
        if (res.ok) {
            const data = await res.json();
            const parts = [];
            if (data.folders.length) parts.push(`${data.folders.length} ${data.folders.length === 1 ? 'folder' : 'folders'}`);
            const files = data.files.length + (data.description !== null ? 1 : 0) + (data.topics.length ? 1 : 0);
            if (files) parts.push(`${files} ${files === 1 ? 'file' : 'files'}`);
            if (parts.length) details = ` and everything in it (${parts.join(' and ')}${node && node.children.length ? ', plus what those folders hold' : ''})`;
        }
    } catch { /* ask without the details */ }
    message += `${details}? This can't be undone.`;
    const ok = await showModal('Delete folder', message, { confirmLabel: 'Delete', danger: true });
    if (ok !== true) return;
    try {
        const res = await fetch(`/api/folders?path=${encodeURIComponent(path)}`, { method: 'DELETE' });
        if (!res.ok) {
            showToast(await readError(res, 'Could not delete the folder'), 'error');
            return;
        }
        showToast(`Deleted ${name}`, 'success');
        await loadMenu();
        if (currentFolderPath === path || currentFolderPath.startsWith(path + '/')) {
            if (isEditMode) cancelEdit();
            goToFolder(parentOf(path), true);
        } else {
            await reloadFolder();
        }
    } catch {
        showToast('Could not delete the folder', 'error');
    }
}

document.getElementById('btn-rename-folder').addEventListener('click', async () => {
    if (!currentFolderPath || !(await confirmLeaveEdit())) return;
    renameFolder(currentFolderPath);
});

document.getElementById('btn-delete-folder').addEventListener('click', () => {
    if (currentFolderPath) deleteFolder(currentFolderPath);
});

// ---------- Uploads ----------

const uploadInput = document.getElementById('upload-input');

document.getElementById('btn-upload').addEventListener('click', () => uploadInput.click());
uploadInput.addEventListener('change', () => {
    const files = [...uploadInput.files];
    uploadInput.value = '';
    if (files.length) uploadFiles(files);
});

async function postUpload(files, folderPath, overwrite) {
    const form = new FormData();
    for (const file of files) form.append('files', file, file.name);
    return fetch(`/api/files/upload?folder=${encodeURIComponent(folderPath)}&overwrite=${overwrite}`, { method: 'POST', body: form });
}

async function uploadFiles(files) {
    const folderPath = currentFolderPath;
    const label = files.length === 1 ? files[0].name : `${files.length} files`;
    const progress = showToast(`Uploading ${label}…`, 'info', 0);
    try {
        let res = await postUpload(files, folderPath, false);
        if (res.status === 409) {
            const data = await res.json().catch(() => ({}));
            const existing = data.existing || [];
            progress.remove();
            const replace = await showModal('Replace files?',
                `${existing.length === 1 ? `${existing[0]} is` : `${existing.join(', ')} are`} already in this folder. Replace ${existing.length === 1 ? 'it' : 'them'}?`,
                { confirmLabel: 'Replace', danger: true });
            if (replace !== true) return;
            showToast(`Uploading ${label}…`, 'info', 3000);
            res = await postUpload(files, folderPath, true);
        }
        if (!res.ok) {
            showToast(await readError(res, 'Upload failed'), 'error');
            return;
        }
        showToast(`Uploaded ${label}`, 'success');
        if (currentFolderPath === folderPath && !isEditMode) await reloadFolder();
        loadMenu();
    } catch {
        showToast('Upload failed', 'error');
    } finally {
        progress.remove();
    }
}

// Files dragged from the desktop onto the folder page are uploaded to the open folder
const dropOverlay = document.getElementById('drop-overlay');
const dropOverlayText = document.getElementById('drop-overlay-text');
let dragDepth = 0;

function isFileDrag(e) {
    return activePage === 'folder' && !!folder && !isEditMode && [...(e.dataTransfer?.types || [])].includes('Files');
}

document.addEventListener('dragenter', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    if (dragDepth++ === 0) {
        dropOverlayText.textContent = `Drop to upload to ${folder.name}`;
        dropOverlay.hidden = false;
    }
});

document.addEventListener('dragover', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
});

document.addEventListener('dragleave', (e) => {
    if (!isFileDrag(e)) return;
    if (--dragDepth <= 0) {
        dragDepth = 0;
        dropOverlay.hidden = true;
    }
});

document.addEventListener('drop', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    dragDepth = 0;
    dropOverlay.hidden = true;
    const files = [...e.dataTransfer.files].filter(f => f.size > 0 || f.type);
    if (files.length) uploadFiles(files);
    else showToast('Folders can\'t be uploaded; drop the files in them instead', 'warning');
});

// ---------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------

(async function init() {
    loadTopicList();
    await Promise.all([loadMenu(), loadExportFormats()]);
    if (APP_PAGE_HASHES[location.hash]) {
        // Show the root folder behind the Settings or Account page, so leaving it has something to show
        currentFolderPath = '';
        await openAppPage(APP_PAGE_HASHES[location.hash]);
        return;
    }
    await openFolder(pathFromHash(location.hash) ?? '');
})();
