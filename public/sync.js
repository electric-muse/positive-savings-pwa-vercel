const SYNC_TABLE = "positive_savings_records";

let syncClient = null;
let syncUser = null;
let syncTimer = null;
let isSyncing = false;

const syncButton = document.querySelector("#syncButton");
const syncDialog = document.querySelector("#syncDialog");
const closeSyncDialogButton = document.querySelector("#closeSyncDialog");
const syncForm = document.querySelector("#syncForm");
const syncEmail = document.querySelector("#syncEmail");
const sendSyncLinkButton = document.querySelector("#sendSyncLink");
const syncSignOutButton = document.querySelector("#syncSignOut");
const syncDialogCopy = document.querySelector("#syncDialogCopy");

bootSync();

function bootSync() {
  syncButton.addEventListener("click", () => {
    if (syncUser) {
      synchronizeWithCloud();
      return;
    }

    openSyncDialog();
  });

  closeSyncDialogButton.addEventListener("click", closeSyncDialog);
  syncDialog.addEventListener("click", (event) => {
    if (event.target === syncDialog) closeSyncDialog();
  });
  syncForm.addEventListener("submit", sendMagicLink);
  syncSignOutButton.addEventListener("click", signOut);

  window.addEventListener("positive-savings:records-changed", (event) => {
    if (event.detail?.source !== "cloud") {
      scheduleCloudSync();
    }
  });

  configureCloudSync();
}

async function configureCloudSync() {
  try {
    const response = await fetch("api/sync-config", { cache: "no-store" });
    if (!response.ok) throw new Error("Sync configuration is unavailable");

    const config = await response.json();
    if (!config.configured || !window.supabase?.createClient) {
      setSyncState("同步待配置", "idle");
      return;
    }

    syncClient = window.supabase.createClient(
      config.url,
      config.publishableKey,
      {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
        },
      }
    );

    const { data } = await syncClient.auth.getSession();
    syncUser = data.session?.user || null;
    updateSyncUi();

    syncClient.auth.onAuthStateChange((_event, session) => {
      syncUser = session?.user || null;
      updateSyncUi();
      if (syncUser) {
        window.setTimeout(() => synchronizeWithCloud(), 0);
      }
    });

    if (syncUser) {
      await synchronizeWithCloud();
    }
  } catch {
    setSyncState("本地记录", "idle");
  }
}

function openSyncDialog() {
  if (!syncClient) {
    syncDialogCopy.textContent = "同步连接还在准备中，稍后再试一次。";
  }

  if (typeof syncDialog.showModal === "function") {
    syncDialog.showModal();
  } else {
    syncDialog.setAttribute("open", "");
  }
}

function closeSyncDialog() {
  if (typeof syncDialog.close === "function") {
    syncDialog.close();
  } else {
    syncDialog.removeAttribute("open");
  }
}

async function sendMagicLink(event) {
  event.preventDefault();
  if (!syncClient) {
    syncDialogCopy.textContent = "同步连接暂时不可用，请检查网络后再试。";
    return;
  }

  const email = syncEmail.value.trim();
  if (!email) return;

  sendSyncLinkButton.disabled = true;
  sendSyncLinkButton.textContent = "发送中";

  try {
    const { error } = await syncClient.auth.signInWithOtp({
      email,
      options: {
        emailRedirectTo: window.location.origin + "/",
      },
    });

    if (error) throw error;

    syncDialogCopy.textContent = "登录链接已经发出。请在这个邮箱里打开它，再回到这里。";
  } catch {
    syncDialogCopy.textContent = "登录链接暂时没有发出。请检查邮箱和网络后再试。";
  } finally {
    sendSyncLinkButton.disabled = false;
    sendSyncLinkButton.textContent = "发送登录链接";
  }
}

async function signOut() {
  if (!syncClient) return;

  await syncClient.auth.signOut();
  syncUser = null;
  updateSyncUi();
  closeSyncDialog();
}

function updateSyncUi() {
  const signedIn = Boolean(syncUser);
  syncForm.hidden = signedIn;
  syncSignOutButton.hidden = !signedIn;

  if (signedIn) {
    const email = syncUser.email || "当前邮箱";
    syncDialogCopy.textContent = "已用 " + email + " 登录。手机和电脑会同步到这份记录里。";
    setSyncState("已登录同步", "synced");
  } else {
    syncDialogCopy.textContent = "用同一个邮箱登录手机和电脑，记录会安静地汇到同一处。";
    setSyncState("登录同步", "idle");
  }
}

function scheduleCloudSync() {
  if (!syncClient || !syncUser || isSyncing) return;

  window.clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => synchronizeWithCloud(), 700);
}

async function synchronizeWithCloud() {
  if (!syncClient || !syncUser || isSyncing || !window.positiveSavingsStore) {
    return;
  }

  isSyncing = true;
  setSyncState("正在同步", "syncing");

  try {
    const remoteResult = await syncClient
      .from(SYNC_TABLE)
      .select("*")
      .order("created_at", { ascending: false });

    if (remoteResult.error) throw remoteResult.error;

    const localRecords = window.positiveSavingsStore.getRecords();
    const remoteRecords = remoteResult.data.map(fromCloudRecord);
    const merged = mergeRecords(localRecords, remoteRecords);

    if (merged.upload.length > 0) {
      const uploadResult = await syncClient
        .from(SYNC_TABLE)
        .upsert(
          merged.upload.map(toCloudRecord),
          { onConflict: "id" }
        );

      if (uploadResult.error) throw uploadResult.error;
    }

    window.positiveSavingsStore.replaceRecords(merged.records, "cloud");
    setSyncState("已同步", "synced");
  } catch {
    setSyncState("同步待重试", "idle");
  } finally {
    isSyncing = false;
  }
}

function mergeRecords(localRecords, remoteRecords) {
  const remoteById = new Map(remoteRecords.map((record) => [record.id, record]));
  const localById = new Map(localRecords.map((record) => [record.id, record]));
  const records = [];
  const upload = [];

  localRecords.forEach((localRecord) => {
    const remoteRecord = remoteById.get(localRecord.id);
    if (!remoteRecord || isSameOrNewer(localRecord, remoteRecord)) {
      records.push(localRecord);
      if (!remoteRecord || isNewer(localRecord, remoteRecord)) {
        upload.push(localRecord);
      }
      return;
    }

    records.push(remoteRecord);
  });

  remoteRecords.forEach((remoteRecord) => {
    if (!localById.has(remoteRecord.id)) {
      records.push(remoteRecord);
    }
  });

  records.sort((left, right) => {
    return new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime();
  });

  return { records, upload };
}

function isSameOrNewer(left, right) {
  return new Date(left.updatedAt).getTime() >= new Date(right.updatedAt).getTime();
}

function isNewer(left, right) {
  return new Date(left.updatedAt).getTime() > new Date(right.updatedAt).getTime();
}

function fromCloudRecord(record) {
  return {
    id: record.id,
    text: record.text || "",
    accounts: Array.isArray(record.accounts) ? record.accounts : [],
    meaning: record.meaning || "",
    createdAt: record.created_at,
    updatedAt: record.updated_at,
    deletedAt: record.deleted_at,
  };
}

function toCloudRecord(record) {
  return {
    id: record.id,
    user_id: syncUser.id,
    text: record.text,
    accounts: record.accounts,
    meaning: record.meaning,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    deleted_at: record.deletedAt,
  };
}

function setSyncState(label, state) {
  syncButton.textContent = label;
  syncButton.classList.remove("synced", "syncing");
  if (state === "synced") syncButton.classList.add("synced");
  if (state === "syncing") syncButton.classList.add("syncing");
}
