// Settings page (General: root folder, allowed hosts, SolidCraft tool and mesh quality; MCP server) and the Change password form on the
// Account page. Both pages are opened from the account menu.
// Loaded before app.js; uses showToast, readError and loadMenu from app.js only when the user acts,
// after all scripts have loaded.

// Called by app.js each time the Settings page is shown
function loadSettingsPage() {
    loadGeneralSettings();
    loadMcpStatus();
    document.getElementById('settings-status').textContent = '';
}

// ---------------------------------------------------------------------
// General
// ---------------------------------------------------------------------

const settingsForm = document.getElementById('settings-form');
const settingsStatus = document.getElementById('settings-status');
const inputRootDir = document.getElementById('settings-root-dir');
const rootDirHint = document.getElementById('settings-root-hint');
const inputAllowedHosts = document.getElementById('settings-allowed-hosts');
const inputSolidCraftCli = document.getElementById('settings-solidcraft-cli');
const solidCraftHint = document.getElementById('settings-solidcraft-hint');
const inputMeshQuality = document.getElementById('settings-mesh-quality');
const SOLIDCRAFT_HINT = solidCraftHint.textContent;
const ROOT_HINT = rootDirHint.textContent;

function renderGeneralSettings(data) {
    inputRootDir.value = data.rootDirectory || '';
    inputRootDir.placeholder = data.defaultRootDirectory || '';
    inputAllowedHosts.value = data.allowedHosts || '';
    inputAllowedHosts.placeholder = '*';
    inputSolidCraftCli.value = data.solidCraftCli || '';
    inputSolidCraftCli.placeholder = 'solidcraft-cli';
    solidCraftHint.textContent = `${SOLIDCRAFT_HINT} Now: ${data.solidCraftCliPath || 'not found'}`;
    inputMeshQuality.value = data.meshQuality || 'standard';
    rootDirHint.textContent = `${ROOT_HINT} Now: ${data.rootPath}`;
}

async function loadGeneralSettings() {
    try {
        const res = await fetch('/api/settings');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        renderGeneralSettings(await res.json());
    } catch {
        showToast('Failed to load settings', 'error');
    }
}

settingsForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    settingsStatus.textContent = '';
    const button = settingsForm.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
        const res = await fetch('/api/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ rootDirectory: inputRootDir.value, allowedHosts: inputAllowedHosts.value, solidCraftCli: inputSolidCraftCli.value, meshQuality: inputMeshQuality.value })
        });
        if (!res.ok) {
            showToast(await readError(res, 'Failed to save settings'), 'error');
            return;
        }
        renderGeneralSettings(await res.json());
        settingsStatus.textContent = 'Settings saved.';
        // The root folder, the SolidCraft tool and the mesh quality may have changed
        loadMenu();
        loadTopicList();
        loadExportFormats();
    } catch {
        showToast('Failed to save settings', 'error');
    } finally {
        button.disabled = false;
    }
});

// ---------------------------------------------------------------------
// MCP API key
// ---------------------------------------------------------------------

const mcpUrlInput = document.getElementById('settings-mcp-url');
const mcpStatus = document.getElementById('settings-mcp-status');
const mcpKeyRow = document.getElementById('settings-mcp-key-row');
const mcpKeyInput = document.getElementById('settings-mcp-key');
const mcpGenerateBtn = document.getElementById('settings-mcp-generate-btn');
const mcpRevokeBtn = document.getElementById('settings-mcp-revoke-btn');

function renderMcpStatus(exists) {
    mcpStatus.textContent = exists
        ? 'An API key is active. Generating a new key replaces it.'
        : 'No API key yet. MCP access is disabled until you generate one.';
    mcpGenerateBtn.textContent = exists ? 'Generate new API key' : 'Generate API key';
    mcpRevokeBtn.hidden = !exists;
}

async function loadMcpStatus() {
    mcpUrlInput.value = `${location.origin}/mcp`;
    mcpKeyRow.hidden = true;
    mcpKeyInput.value = '';
    try {
        const res = await fetch('/api/auth/api-key');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        renderMcpStatus((await res.json()).exists);
    } catch {
        mcpStatus.textContent = 'Could not load API key status.';
    }
}

mcpGenerateBtn.addEventListener('click', async () => {
    try {
        const res = await fetch('/api/auth/api-key', { method: 'POST' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        mcpKeyInput.value = data.apiKey;
        mcpKeyRow.hidden = false;
        renderMcpStatus(true);
        mcpKeyInput.select();
    } catch {
        showToast('Failed to generate API key', 'error');
    }
});

mcpRevokeBtn.addEventListener('click', async () => {
    try {
        const res = await fetch('/api/auth/api-key', { method: 'DELETE' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        mcpKeyRow.hidden = true;
        mcpKeyInput.value = '';
        renderMcpStatus(false);
        showToast('API key revoked', 'success');
    } catch {
        showToast('Failed to revoke API key', 'error');
    }
});

document.getElementById('settings-mcp-copy-btn').addEventListener('click', async () => {
    try {
        await navigator.clipboard.writeText(mcpKeyInput.value);
        showToast('API key copied', 'success');
    } catch {
        mcpKeyInput.select();
        showToast('Press Ctrl+C / Cmd+C to copy the key', 'info');
    }
});

// ---------------------------------------------------------------------
// Change password (Account page)
// ---------------------------------------------------------------------

const passwordForm = document.getElementById('password-form');
const inputCurrentPassword = document.getElementById('settings-current-password');
const inputNewPassword = document.getElementById('settings-new-password');
const inputConfirmPassword = document.getElementById('settings-confirm-password');

passwordForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const currentPassword = inputCurrentPassword.value;
    const newPassword = inputNewPassword.value;
    if (!currentPassword || !newPassword) {
        showToast('Enter your current and new password', 'warning');
        (currentPassword ? inputNewPassword : inputCurrentPassword).focus();
        return;
    }
    if (newPassword !== inputConfirmPassword.value) {
        showToast('New passwords do not match', 'warning');
        inputConfirmPassword.focus();
        return;
    }
    try {
        const res = await fetch('/api/auth/change-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ currentPassword, newPassword })
        });
        if (!res.ok) {
            const message = res.status === 429
                ? 'Too many attempts. Wait a minute and try again.'
                : await readError(res, 'Failed to change password');
            showToast(message, 'error');
            return;
        }
        inputCurrentPassword.value = inputNewPassword.value = inputConfirmPassword.value = '';
        showToast('Password changed', 'success');
    } catch {
        showToast('Failed to change password', 'error');
    }
});
