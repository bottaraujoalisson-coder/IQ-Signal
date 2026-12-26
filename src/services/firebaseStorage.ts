import { signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { auth, db, googleProvider, handleFirestoreError, OperationType } from '../firebase';
import type { QuadCodeScriptDefinition, StrategyType } from '../types';
import {
  clampChartBars,
  sanitizeFirestoreId,
  sanitizeScriptPayload,
  sanitizeVaultPayload,
  type UserVaultData,
} from './vaultSanitizers';

export {
  clampChartBars,
  sanitizeFirestoreId,
  sanitizeScriptPayload,
  sanitizeVaultPayload,
  type UserVaultData,
};

const ALLOWED_STRATEGIES = new Set<string>([
  'quadcode_script',
  'sma100_macd_rsi',
  'consecutive_candles',
  'custom_backend',
  'consecutive_3',
]);

export async function signInWithGoogle(): Promise<User> {
  const cred = await signInWithPopup(auth, googleProvider);
  return cred.user;
}

export async function signOutFirebase(): Promise<void> {
  await signOut(auth);
}

export async function loadUserVaultAndScripts(uid: string): Promise<{
  vault: UserVaultData | null;
  scripts: QuadCodeScriptDefinition[];
}> {
  const userPath = `users/${uid}`;
  let vault: UserVaultData | null = null;
  let vaultExists = false;

  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (snap.exists()) {
      vaultExists = true;
      const d = snap.data();
      vault = {
        backendUrl: typeof d.backendUrl === 'string' ? d.backendUrl : '',
        iqEmail: typeof d.iqEmail === 'string' ? d.iqEmail : '',
        iqPassword: typeof d.iqPassword === 'string' ? d.iqPassword : '',
        telegramToken: typeof d.telegramToken === 'string' ? d.telegramToken : '',
        telegramChatId: typeof d.telegramChatId === 'string' ? d.telegramChatId : '',
        globalTimeframe:
          d.globalTimeframe === 300 || d.globalTimeframe === 900 ? d.globalTimeframe : 60,
        globalStrategy: ALLOWED_STRATEGIES.has(String(d.globalStrategy))
          ? (d.globalStrategy as StrategyType)
          : 'quadcode_script',
        globalScriptId:
          typeof d.globalScriptId === 'string' && d.globalScriptId.trim()
            ? d.globalScriptId
            : 'confluencia-total-v3',
        consecutiveCandles:
          typeof d.consecutiveCandles === 'number'
            ? Math.max(2, Math.min(10, Math.round(d.consecutiveCandles)))
            : 3,
        chartVisibleBars:
          typeof d.chartVisibleBars === 'number' ? clampChartBars(d.chartVisibleBars) : 40,
        autoTop20Enabled: typeof d.autoTop20Enabled === 'boolean' ? d.autoTop20Enabled : true,
        operationMode: d.operationMode === 'auto_trade' ? 'auto_trade' : 'signals_only',
        marketType: d.marketType === 'digital' ? 'digital' : 'binary',
        amount: typeof d.amount === 'number' && d.amount >= 1 ? d.amount : 2,
        stopWin: typeof d.stopWin === 'number' && d.stopWin >= 1 ? d.stopWin : 20,
        stopLoss: typeof d.stopLoss === 'number' && d.stopLoss >= 1 ? d.stopLoss : 10,
      };
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  if (!vaultExists) {
    return { vault: null, scripts: [] };
  }

  const scriptsPath = `users/${uid}/scripts`;
  const scripts: QuadCodeScriptDefinition[] = [];
  try {
    const q = query(
      collection(db, 'users', uid, 'scripts'),
      where('ownerId', '==', uid),
      limit(50),
    );
    const snapshot = await getDocs(q);
    snapshot.forEach((docSnap) => {
      const d = docSnap.data();
      if (typeof d.name === 'string' && typeof d.code === 'string') {
        const updatedAt =
          d.updatedAt && typeof d.updatedAt.toDate === 'function'
            ? d.updatedAt.toDate().toISOString()
            : new Date().toISOString();
        scripts.push({
          id: typeof d.id === 'string' ? d.id : docSnap.id,
          name: d.name,
          shortName:
            typeof d.shortName === 'string' && d.shortName.trim()
              ? d.shortName
              : d.name.slice(0, 18).toUpperCase(),
          language: d.language === 'lua' ? 'lua' : 'javascript',
          code: d.code,
          updatedAt,
        });
      }
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, scriptsPath);
  }

  return { vault, scripts };
}

export async function saveUserVault(uid: string, input: UserVaultData): Promise<void> {
  const userPath = `users/${uid}`;
  const docRef = doc(db, 'users', uid);
  const sanitized = sanitizeVaultPayload(uid, input);

  let exists = false;
  try {
    const existingSnap = await getDoc(docRef);
    exists = existingSnap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }

  try {
    if (!exists) {
      await setDoc(docRef, {
        ...sanitized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const { ownerId: _omitOwner, ...mutableFields } = sanitized;
      await updateDoc(docRef, {
        ...mutableFields,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, exists ? OperationType.UPDATE : OperationType.CREATE, userPath);
  }
}

export async function saveUserScriptToCloud(
  uid: string,
  script: QuadCodeScriptDefinition,
  vaultFallback?: Partial<UserVaultData>,
): Promise<string> {
  // Ensure parent UserVault exists first so Master Gate passes cleanly
  const parentRef = doc(db, 'users', uid);
  try {
    const parentSnap = await getDoc(parentRef);
    if (!parentSnap.exists()) {
      await saveUserVault(uid, {
        backendUrl: vaultFallback?.backendUrl ?? '',
        iqEmail: vaultFallback?.iqEmail ?? '',
        iqPassword: vaultFallback?.iqPassword ?? '',
        telegramToken: vaultFallback?.telegramToken ?? '',
        telegramChatId: vaultFallback?.telegramChatId ?? '',
        globalTimeframe: vaultFallback?.globalTimeframe ?? 60,
        globalStrategy: vaultFallback?.globalStrategy ?? 'quadcode_script',
        globalScriptId: vaultFallback?.globalScriptId ?? 'confluencia-total-v3',
        consecutiveCandles: vaultFallback?.consecutiveCandles ?? 3,
        chartVisibleBars: vaultFallback?.chartVisibleBars ?? 40,
        autoTop20Enabled: vaultFallback?.autoTop20Enabled ?? true,
        operationMode: vaultFallback?.operationMode ?? 'signals_only',
        marketType: vaultFallback?.marketType ?? 'binary',
        amount: vaultFallback?.amount ?? 2,
        stopWin: vaultFallback?.stopWin ?? 20,
        stopLoss: vaultFallback?.stopLoss ?? 10,
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `users/${uid}`);
  }

  const sanitized = sanitizeScriptPayload(uid, script);
  const scriptPath = `users/${uid}/scripts/${sanitized.id}`;
  const scriptRef = doc(db, 'users', uid, 'scripts', sanitized.id);

  let exists = false;
  try {
    const existingSnap = await getDoc(scriptRef);
    exists = existingSnap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, scriptPath);
  }

  try {
    if (!exists) {
      await setDoc(scriptRef, {
        ...sanitized,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(scriptRef, {
        name: sanitized.name,
        shortName: sanitized.shortName,
        language: sanitized.language,
        code: sanitized.code,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, exists ? OperationType.UPDATE : OperationType.CREATE, scriptPath);
  }

  return sanitized.id;
}

export async function deleteUserScriptFromCloud(uid: string, scriptId: string): Promise<void> {
  const safeId = sanitizeFirestoreId(scriptId, 'script');
  const scriptPath = `users/${uid}/scripts/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'scripts', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, scriptPath);
  }
}
