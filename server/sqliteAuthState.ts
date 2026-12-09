import * as Baileys from '@whiskeysockets/baileys';
import type {
  AuthenticationCreds,
  AuthenticationState,
  SignalDataSet,
  SignalDataTypeMap,
} from '@whiskeysockets/baileys';
import { sqliteStore } from './db.js';

const { initAuthCreds, BufferJSON, proto } = Baileys as unknown as {
  initAuthCreds: () => AuthenticationCreds;
  BufferJSON: {
    replacer: (key: string, value: any) => any;
    reviver: (key: string, value: any) => any;
  };
  proto: any;
};

/**
 * Baileys AuthenticationState backed entirely by local SQLite (auth_creds & auth_keys).
 * Survives server restarts on Android Node 18 without writing hundreds of individual JSON files.
 */
export async function useSQLiteAuthState(): Promise<{
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
  clearState: () => Promise<void>;
}> {
  await sqliteStore.init();

  let creds: AuthenticationCreds;
  const existingCredsRaw = sqliteStore.getAuthCredsRaw();
  if (existingCredsRaw) {
    try {
      creds = JSON.parse(existingCredsRaw, BufferJSON.reviver);
    } catch {
      creds = initAuthCreds();
    }
  } else {
    creds = initAuthCreds();
  }

  return {
    state: {
      creds,
      keys: {
        get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
          const data: { [id: string]: SignalDataTypeMap[T] } = {};
          for (const id of ids) {
            const raw = sqliteStore.getAuthKeyRaw(String(type), id);
            if (!raw) continue;
            try {
              let value = JSON.parse(raw, BufferJSON.reviver);
              if (type === 'app-state-sync-key' && value && proto?.Message?.AppStateSyncKeyData) {
                value = proto.Message.AppStateSyncKeyData.fromObject(value);
              }
              data[id] = value;
            } catch {
              // Skip corrupted key
            }
          }
          return data;
        },
        set: async (data: SignalDataSet) => {
          for (const category of Object.keys(data) as Array<keyof SignalDataSet>) {
            const categoryMap = data[category];
            if (!categoryMap) continue;
            for (const id of Object.keys(categoryMap)) {
              const value = categoryMap[id];
              if (value) {
                const serialized = JSON.stringify(value, BufferJSON.replacer);
                sqliteStore.setAuthKeyRaw(String(category), id, serialized);
              } else {
                sqliteStore.deleteAuthKey(String(category), id);
              }
            }
          }
        },
      },
    },
    saveCreds: async () => {
      const serialized = JSON.stringify(creds, BufferJSON.replacer);
      sqliteStore.setAuthCredsRaw(serialized);
    },
    clearState: async () => {
      sqliteStore.clearAllAuth();
      creds = initAuthCreds();
    },
  };
}
