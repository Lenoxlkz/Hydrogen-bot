import { randomBytes } from 'node:crypto';
import * as Baileys from '@whiskeysockets/baileys';
import type { WASocket, AuthenticationState } from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import pino from 'pino';
import { sqliteStore, BotCommandRecord, BotLogRecord } from './db.js';
import { useSQLiteAuthState } from './sqliteAuthState.js';

// Safe ESM/CJS interop for @whiskeysockets/baileys 6.7.x
const baileysNS: any =
  (Baileys as any).makeWASocket ? Baileys : (Baileys as any).default || Baileys;

const makeWASocket: (config: any) => WASocket =
  baileysNS.makeWASocket ||
  (typeof (Baileys as any).default === 'function' ? (Baileys as any).default : null);

const DisconnectReason: Record<string, number> =
  baileysNS.DisconnectReason || {
    loggedOut: 401,
    restartRequired: 515,
    connectionClosed: 428,
    connectionLost: 408,
    timedOut: 408,
  };

const Browsers = baileysNS.Browsers || {
  ubuntu: (name: string) => ['Ubuntu', name, '22.04.4'],
};

const fetchLatestWaWebVersion: (opts?: any) => Promise<{ version: [number, number, number]; isLatest: boolean }> =
  baileysNS.fetchLatestWaWebVersion;
const fetchLatestBaileysVersion: () => Promise<{ version: [number, number, number]; isLatest: boolean }> =
  baileysNS.fetchLatestBaileysVersion;
const bytesToCrockford: (buf: Buffer) => string = baileysNS.bytesToCrockford;
const derivePairingCodeKey: (pairingCode: string, salt: Buffer) => Promise<Buffer> = baileysNS.derivePairingCodeKey;
const aesEncryptCTR: (plaintext: Buffer, key: Buffer, iv: Buffer) => Buffer = baileysNS.aesEncryptCTR;
const jidEncode: (user: string, server: string) => string = baileysNS.jidEncode;
const S_WHATSAPP_NET: string = baileysNS.S_WHATSAPP_NET || 's.whatsapp.net';

export type BotConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'waiting_pairing'
  | 'pairing_device'
  | 'connected'
  | 'error';

export interface BotPublicStatus {
  status: BotConnectionStatus;
  pairingCode: string | null;
  phoneNumber: string | null;
  expiresAt: number | null;
  connectedAt: number | null;
  connectedUser: {
    id: string;
    name: string;
    phone: string;
  } | null;
  lastLatencyMs: number | null;
  lastError: string | null;
  statusMessage: string;
  uptimeSeconds: number;
  runtime: {
    nodeVersion: string;
    platform: string;
    arch: string;
    memoryMb: number;
    pid: number;
  };
  diagnostics: ReturnType<typeof sqliteStore.getDatabaseDiagnostics>;
}

function formatUptime(secondsTotal: number): string {
  const s = Math.max(0, Math.floor(secondsTotal));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const parts: string[] = [];
  if (d > 0) parts.push(`${d}d`);
  if (h > 0 || d > 0) parts.push(`${h}h`);
  parts.push(`${m}m`);
  parts.push(`${sec}s`);
  return parts.join(' ');
}

function maskPhone(digits: string): string {
  const clean = digits.replace(/\D/g, '');
  if (clean.length <= 6) return `+${clean}`;
  return `+${clean.slice(0, 3)} ${'*'.repeat(Math.max(2, clean.length - 7))} ${clean.slice(-4)}`;
}

class BotManager {
  private sock: WASocket | null = null;
  private status: BotConnectionStatus = 'disconnected';
  private pairingCode: string | null = null;
  private phoneNumber: string | null = null;
  private expiresAt: number | null = null;
  private connectedAt: number | null = null;
  private connectedUser: BotPublicStatus['connectedUser'] = null;
  private lastLatencyMs: number | null = null;
  private lastError: string | null = null;
  private statusMessage = 'Listo para vincular dispositivo mediante Pairing Code.';

  private initialized = false;
  private intentionalClose = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pairingExpireTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private sentMessageIds = new Set<string>();
  private statusListeners = new Set<(status: BotPublicStatus) => void>();
  private startedAt = Date.now();
  private logger = pino({ level: 'silent' });

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    await sqliteStore.init();
    const diag = sqliteStore.getDatabaseDiagnostics();

    if (diag.authRegistered) {
      this.statusMessage = 'Sesión encontrada en SQLite. Reconectando bot...';
      sqliteStore.addLog({
        level: 'info',
        source: 'system',
        summary: 'Sesión previa detectada en SQLite. Iniciando reconexión automática.',
      });
      // Non-blocking boot connect
      this.connectSocket({ isAutoBoot: true }).catch((err) => {
        sqliteStore.addLog({
          level: 'error',
          source: 'system',
          summary: `Error al reconectar sesión previa: ${err?.message || 'desconocido'}`,
        });
      });
    } else {
      sqliteStore.addLog({
        level: 'info',
        source: 'system',
        summary: 'Motor Baileys + SQLite inicializado. Esperando vinculación.',
      });
    }
  }

  getStatus(): BotPublicStatus {
    const diagnostics = sqliteStore.getDatabaseDiagnostics();
    return {
      status: this.status,
      pairingCode: this.pairingCode,
      phoneNumber: this.phoneNumber,
      expiresAt: this.expiresAt,
      connectedAt: this.connectedAt,
      connectedUser: this.connectedUser,
      lastLatencyMs: this.lastLatencyMs,
      lastError: this.lastError,
      statusMessage: this.statusMessage,
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      runtime: {
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
        pid: process.pid,
      },
      diagnostics,
    };
  }

  subscribeStatus(listener: (status: BotPublicStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  subscribeLogs(listener: (log: BotLogRecord) => void): () => void {
    return sqliteStore.subscribeLogs(listener);
  }

  private emitStatus(): void {
    const snapshot = this.getStatus();
    this.statusListeners.forEach((cb) => {
      try {
        cb(snapshot);
      } catch {
        // Ignore subscriber error
      }
    });
  }

  private clearTimers(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pairingExpireTimer) {
      clearTimeout(this.pairingExpireTimer);
      this.pairingExpireTimer = null;
    }
  }

  private teardownSocket(): void {
    this.clearTimers();
    if (this.sock) {
      this.intentionalClose = true;
      try {
        this.sock.ev.removeAllListeners('connection.update');
        this.sock.ev.removeAllListeners('creds.update');
        this.sock.ev.removeAllListeners('messages.upsert');
        this.sock.end(undefined);
      } catch {
        // Ignore close errors
      }
      this.sock = null;
    }
  }

  async requestPairing(rawPhoneDigits: string): Promise<BotPublicStatus> {
    await this.init();

    const digits = rawPhoneDigits.replace(/\D/g, '');
    if (digits.length < 8 || digits.length > 16) {
      throw new Error('El número telefónico debe contener entre 8 y 16 dígitos en formato internacional.');
    }

    if (this.status === 'connected' && this.connectedUser) {
      throw new Error(
        `Ya existe una sesión activa (${this.connectedUser.name || this.connectedUser.phone}). Desvincúlala primero para enlazar otro número.`
      );
    }

    if (!makeWASocket) {
      throw new Error('No se pudo cargar makeWASocket de @whiskeysockets/baileys.');
    }

    // Reset any stale partial session and clear unregistered auth creds
    this.teardownSocket();
    sqliteStore.clearAllAuth();

    this.status = 'connecting';
    this.pairingCode = null;
    this.expiresAt = null;
    this.connectedAt = null;
    this.connectedUser = null;
    this.lastError = null;
    this.phoneNumber = maskPhone(digits);
    this.statusMessage = 'Abriendo túnel seguro con WhatsApp y preparando código de emparejamiento...';
    this.emitStatus();

    sqliteStore.addLog({
      level: 'info',
      source: 'panel',
      sender: this.phoneNumber,
      summary: `Solicitando Pairing Code para ${this.phoneNumber}`,
    });

    const pairingResult = await this.connectSocket({ pairingPhone: digits });
    return pairingResult;
  }

  async reconnect(): Promise<BotPublicStatus> {
    await this.init();
    const diag = sqliteStore.getDatabaseDiagnostics();
    if (!diag.authRegistered) {
      throw new Error('No hay ninguna sesión guardada en SQLite para reconectar. Genera un Pairing Code primero.');
    }
    this.teardownSocket();
    this.reconnectAttempts = 0;
    return this.connectSocket({ isReconnect: true });
  }

  async disconnect(clearAuth: boolean = false): Promise<BotPublicStatus> {
    await this.init();
    this.clearTimers();

    const activeSock = this.sock;
    this.intentionalClose = true;

    if (activeSock) {
      try {
        if (clearAuth && this.status === 'connected') {
          await activeSock.logout().catch(() => {});
        }
        activeSock.end(undefined);
      } catch {
        // Ignore teardown issues
      }
      this.sock = null;
    }

    if (clearAuth) {
      sqliteStore.clearAllAuth();
      this.phoneNumber = null;
      this.connectedUser = null;
      this.connectedAt = null;
      this.lastLatencyMs = null;
      this.statusMessage = 'Sesión desvinculada y credenciales purgadas de SQLite.';
      sqliteStore.addLog({
        level: 'warn',
        source: 'panel',
        summary: 'Sesión desvinculada y credenciales eliminadas de SQLite.',
      });
    } else {
      this.statusMessage = 'Bot desconectado manualmente (credenciales conservadas en SQLite).';
      sqliteStore.addLog({
        level: 'info',
        source: 'panel',
        summary: 'Bot pausado/desconectado manualmente manteniendo credenciales en SQLite.',
      });
    }

    this.status = 'disconnected';
    this.pairingCode = null;
    this.expiresAt = null;
    this.lastError = null;
    this.emitStatus();
    return this.getStatus();
  }

  private async connectSocket(options: {
    pairingPhone?: string;
    isAutoBoot?: boolean;
    isReconnect?: boolean;
  }): Promise<BotPublicStatus> {
    if (!makeWASocket) {
      throw new Error('Motor Baileys no disponible.');
    }

    this.intentionalClose = false;
    const { state, saveCreds } = await useSQLiteAuthState();

    let waVersion: [number, number, number] | undefined;
    try {
      const versionFetcher = fetchLatestWaWebVersion
        ? () => fetchLatestWaWebVersion({})
        : fetchLatestBaileysVersion;
      if (versionFetcher) {
        const latest = await Promise.race([
          versionFetcher(),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 3500)),
        ]);
        if (latest?.version) {
          waVersion = latest.version;
        }
      }
    } catch {
      // Fall back to Baileys bundled WA Web version
    }

    if (this.status !== 'pairing_device') {
      this.status = 'connecting';
      this.statusMessage = options.pairingPhone
        ? 'Conectando con servidores de WhatsApp para solicitar código...'
        : 'Conectando bot con sesión SQLite...';
      this.emitStatus();
    }

    const sock = makeWASocket({
      ...(waVersion ? { version: waVersion } : {}),
      auth: state,
      logger: this.logger,
      printQRInTerminal: false,
      browser: Browsers.ubuntu ? Browsers.ubuntu('Chrome') : ['Ubuntu', 'Chrome', '22.04.4'],
      markOnlineOnConnect: true,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false,
      connectTimeoutMs: 25000,
      defaultQueryTimeoutMs: 20000,
    });

    this.sock = sock;

    // Persist Signal / Noise credential updates into local SQLite
    sock.ev.on('creds.update', async () => {
      try {
        await saveCreds();
      } catch (err: any) {
        sqliteStore.addLog({
          level: 'error',
          source: 'system',
          summary: `Error guardando credenciales en SQLite: ${err?.message || 'desconocido'}`,
        });
      }
    });

    // Listen to incoming WhatsApp messages for commands
    sock.ev.on('messages.upsert', async (upsert: any) => {
      if (!upsert || upsert.type !== 'notify' || !Array.isArray(upsert.messages)) return;
      for (const msg of upsert.messages) {
        await this.handleIncomingMessage(sock, msg).catch((err) => {
          sqliteStore.addLog({
            level: 'error',
            source: 'whatsapp',
            summary: `Error procesando mensaje: ${err?.message || 'desconocido'}`,
          });
        });
      }
    });

    // Promise that resolves when pairing code is generated (if pairingPhone is passed)
    return new Promise<BotPublicStatus>((resolvePairing, rejectPairing) => {
      let pairingAttempted = false;
      let pairingResolved = !options.pairingPhone;
      let pairingFallbackTimer: NodeJS.Timeout | null = null;

      const finishPairingResolve = () => {
        if (!pairingResolved) {
          pairingResolved = true;
          if (pairingFallbackTimer) clearTimeout(pairingFallbackTimer);
          resolvePairing(this.getStatus());
        }
      };

      const finishPairingReject = (err: Error) => {
        if (!pairingResolved) {
          pairingResolved = true;
          if (pairingFallbackTimer) clearTimeout(pairingFallbackTimer);
          rejectPairing(err);
        }
      };

      const requestVerifiedPairingCode = async (
        socket: WASocket,
        authState: AuthenticationState,
        persistCreds: () => Promise<void>,
        digits: string
      ): Promise<string> => {
        if (
          !bytesToCrockford ||
          !derivePairingCodeKey ||
          !aesEncryptCTR ||
          !jidEncode ||
          typeof socket.query !== 'function'
        ) {
          return socket.requestPairingCode(digits);
        }

        const code = bytesToCrockford(randomBytes(5));
        authState.creds.pairingCode = code;
        authState.creds.me = {
          id: jidEncode(digits, 's.whatsapp.net'),
          name: '~',
        };
        await persistCreds();

        const salt = randomBytes(32);
        const randomIv = randomBytes(16);
        const key = await derivePairingCodeKey(code, salt);
        const ciphered = aesEncryptCTR(
          Buffer.from(authState.creds.pairingEphemeralKeyPair.public),
          key,
          randomIv
        );
        const wrappedPublic = Buffer.concat([salt, randomIv, ciphered]);

        // Send companion_hello with canonical companion_platform_id ('1' = Chrome)
        // and await WhatsApp server's <iq type="result"> confirmation instead of blind sendNode
        const resultNode = await socket.query({
          tag: 'iq',
          attrs: {
            to: S_WHATSAPP_NET,
            type: 'set',
            id: socket.generateMessageTag(),
            xmlns: 'md',
          },
          content: [
            {
              tag: 'link_code_companion_reg',
              attrs: {
                jid: authState.creds.me.id,
                stage: 'companion_hello',
                should_show_push_notification: 'true',
              },
              content: [
                {
                  tag: 'link_code_pairing_wrapped_companion_ephemeral_pub',
                  attrs: {},
                  content: wrappedPublic,
                },
                {
                  tag: 'companion_server_auth_key_pub',
                  attrs: {},
                  content: authState.creds.noiseKey.public,
                },
                {
                  tag: 'companion_platform_id',
                  attrs: {},
                  content: '1',
                },
                {
                  tag: 'companion_platform_display',
                  attrs: {},
                  content: 'Chrome (Ubuntu)',
                },
                {
                  tag: 'link_code_pairing_nonce',
                  attrs: {},
                  content: '0',
                },
              ],
            },
          ],
        });

        if (resultNode?.attrs?.type === 'error') {
          throw new Error('WhatsApp rechazó la solicitud de vinculación para este número.');
        }

        return code;
      };

      const attemptRequestPairingCode = async () => {
        if (!options.pairingPhone || pairingAttempted || state.creds.registered) return;
        pairingAttempted = true;
        if (pairingFallbackTimer) {
          clearTimeout(pairingFallbackTimer);
          pairingFallbackTimer = null;
        }

        try {
          this.statusMessage = 'Registrando código de 8 dígitos en servidores de WhatsApp...';
          this.emitStatus();

          const rawCode = await requestVerifiedPairingCode(sock, state, saveCreds, options.pairingPhone);
          const clean = String(rawCode || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
          const formattedCode = clean.length === 8 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;

          this.pairingCode = formattedCode;
          this.status = 'waiting_pairing';
          this.expiresAt = Date.now() + 180_000;
          this.lastError = null;
          this.statusMessage = 'Código confirmado por WhatsApp. Introdúcelo en tu teléfono → Dispositivos vinculados.';
          this.emitStatus();

          sqliteStore.addLog({
            level: 'info',
            source: 'system',
            sender: this.phoneNumber,
            summary: 'Pairing Code confirmado por WhatsApp. Esperando confirmación en el teléfono.',
          });

          // Auto-expire waiting state after 180s if not paired
          if (this.pairingExpireTimer) clearTimeout(this.pairingExpireTimer);
          this.pairingExpireTimer = setTimeout(() => {
            if (this.status === 'waiting_pairing') {
              this.teardownSocket();
              sqliteStore.clearAllAuth();
              this.status = 'error';
              this.pairingCode = null;
              this.expiresAt = null;
              this.lastError = 'El código de vinculación expiró tras 180 segundos.';
              this.statusMessage = 'El código expiró antes de confirmarse en el teléfono.';
              this.emitStatus();
              sqliteStore.addLog({
                level: 'warn',
                source: 'system',
                summary: 'Pairing Code expirado tras 180s.',
              });
            }
          }, 182_000);

          finishPairingResolve();
        } catch (err: any) {
          const rawMsg = err?.message || 'WhatsApp rechazó la solicitud de Pairing Code.';
          const msg = rawMsg.includes('Timed Out')
            ? 'WhatsApp no respondió a tiempo o limitó temporalmente las solicitudes para este número/IP. Espera unos minutos e inténtalo de nuevo.'
            : rawMsg;
          this.status = 'error';
          this.lastError = msg;
          this.statusMessage = msg;
          this.emitStatus();
          sqliteStore.addLog({
            level: 'error',
            source: 'system',
            summary: `Fallo al solicitar Pairing Code: ${msg}`,
          });
          this.teardownSocket();
          finishPairingReject(new Error(msg));
        }
      };

      if (options.pairingPhone && !state.creds.registered) {
        // Trigger once socket handshake completes; fallback after 2.5s if qr event delays
        pairingFallbackTimer = setTimeout(() => {
          attemptRequestPairingCode();
        }, 2500);
      }

      sock.ev.on('connection.update', async (update: any) => {
        const { connection, lastDisconnect, qr } = update;

        // Receiving a QR challenge confirms Noise handshake is open & ready for requestPairingCode
        if (qr && options.pairingPhone && !pairingAttempted && !state.creds.registered) {
          setTimeout(() => attemptRequestPairingCode(), 250);
        }

        if (connection === 'connecting') {
          if (this.status !== 'waiting_pairing' && this.status !== 'pairing_device') {
            this.status = 'connecting';
            this.statusMessage = options.pairingPhone
              ? 'Estableciendo canal cifrado con WhatsApp...'
              : 'Conectando bot con credenciales guardadas...';
            this.emitStatus();
          }
        }

        if (connection === 'open') {
          if (this.pairingExpireTimer) {
            clearTimeout(this.pairingExpireTimer);
            this.pairingExpireTimer = null;
          }
          this.reconnectAttempts = 0;
          this.status = 'connected';
          this.pairingCode = null;
          this.expiresAt = null;
          this.connectedAt = Date.now();
          this.lastError = null;

          const rawId = sock.user?.id || '';
          const phone = rawId.split(':')[0].split('@')[0] || '';
          const userName = sock.user?.name || 'WhatsApp Bot';
          this.connectedUser = {
            id: rawId,
            name: userName,
            phone: phone ? `+${phone}` : this.phoneNumber || 'Vinculado',
          };
          if (phone) {
            this.phoneNumber = maskPhone(phone);
          }

          this.statusMessage = `Bot conectado como ${userName}. Escuchando comandos en tiempo real.`;
          await saveCreds().catch(() => {});

          sqliteStore.addLog({
            level: 'info',
            source: 'whatsapp',
            sender: this.connectedUser.phone,
            summary: `Bot conectado exitosamente como "${userName}" (${this.connectedUser.phone}).`,
          });

          this.emitStatus();
          finishPairingResolve();

          // Measure initial live latency cleanly
          this.measureLatency().catch(() => {});
        }

        if (connection === 'close') {
          if (this.intentionalClose) return;

          const errObj = lastDisconnect?.error as Boom | undefined;
          const statusCode = errObj?.output?.statusCode;
          const reasonText = errObj?.message || 'Conexión cerrada';

          // Restart required (515) commonly occurs right after entering pairing code on phone
          if (statusCode === DisconnectReason.restartRequired || statusCode === 515) {
            if (this.status === 'waiting_pairing' || options.pairingPhone) {
              this.status = 'pairing_device';
              this.statusMessage = 'Código aceptado. Reiniciando socket para finalizar vinculación...';
            } else {
              this.status = 'connecting';
              this.statusMessage = 'WhatsApp solicitó reinicio rápido del socket. Reconectando...';
            }
            this.emitStatus();
            sqliteStore.addLog({
              level: 'info',
              source: 'system',
              summary: 'Reinicio requerido por WhatsApp (515). Reconectando con auth SQLite...',
            });
            this.teardownSocket();
            this.reconnectTimer = setTimeout(() => {
              this.connectSocket({ isReconnect: true }).catch(() => {});
            }, 900);
            finishPairingResolve();
            return;
          }

          if (statusCode === DisconnectReason.loggedOut || statusCode === 401) {
            this.teardownSocket();
            sqliteStore.clearAllAuth();
            this.status = 'disconnected';
            this.pairingCode = null;
            this.expiresAt = null;
            this.connectedAt = null;
            this.connectedUser = null;
            this.lastLatencyMs = null;
            this.lastError = 'Sesión cerrada desde la app de WhatsApp.';
            this.statusMessage = 'Dispositivo desvinculado desde WhatsApp. Vuelve a emparejar cuando quieras.';
            this.emitStatus();
            sqliteStore.addLog({
              level: 'warn',
              source: 'whatsapp',
              summary: 'Sesión cerrada (Logged Out 401). Credenciales limpiadas de SQLite.',
            });
            finishPairingReject(new Error(this.lastError));
            return;
          }

          // Reconnect automatically if credentials are registered and setting allows
          const settings = sqliteStore.getSettings();
          const diag = sqliteStore.getDatabaseDiagnostics();

          if (settings.autoReconnect && diag.authRegistered) {
            this.reconnectAttempts += 1;
            const delayMs = Math.min(30000, 2000 * Math.pow(1.6, Math.min(this.reconnectAttempts - 1, 5)));
            this.status = 'connecting';
            this.statusMessage = `Conexión interrumpida (${statusCode || 'red'}). Reintentando en ${Math.round(delayMs / 1000)}s...`;
            this.emitStatus();
            sqliteStore.addLog({
              level: 'warn',
              source: 'system',
              summary: `Desconexión (${statusCode || reasonText}). Reintento #${this.reconnectAttempts} en ${Math.round(delayMs / 1000)}s.`,
            });
            this.reconnectTimer = setTimeout(() => {
              this.connectSocket({ isReconnect: true }).catch(() => {});
            }, delayMs);
            finishPairingResolve();
            return;
          }

          // Otherwise report error/disconnected
          this.status = 'error';
          this.pairingCode = null;
          this.expiresAt = null;
          this.lastError = `Conexión cerrada (${statusCode || 'error'}): ${reasonText}`;
          this.statusMessage = this.lastError;
          this.emitStatus();
          sqliteStore.addLog({
            level: 'error',
            source: 'system',
            summary: this.lastError,
          });
          finishPairingReject(new Error(this.lastError));
        }
      });

      if (!options.pairingPhone) {
        // Resolve immediately for boot / manual reconnect without blocking HTTP response
        resolvePairing(this.getStatus());
      }
    });
  }

  async measureLatency(): Promise<{
    ok: boolean;
    latencyMs: number;
    socketConnected: boolean;
    statusText: string;
  }> {
    const start = performance.now();

    // Always verify SQLite store responsiveness
    const diag = sqliteStore.getDatabaseDiagnostics();

    if (this.sock && this.status === 'connected') {
      try {
        await Promise.race([
          this.sock.query({
            tag: 'iq',
            attrs: {
              to: 's.whatsapp.net',
              type: 'get',
              xmlns: 'w:p',
            },
          }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 3500)),
        ]);
        const ms = Math.max(1, Math.round(performance.now() - start));
        this.lastLatencyMs = ms;
        this.emitStatus();
        return {
          ok: diag.writable,
          latencyMs: ms,
          socketConnected: true,
          statusText: 'Bot Online',
        };
      } catch {
        // Fallback to local runtime probe if IQ ping times out or isn't acknowledged
        const ms = Math.max(1, Math.round(performance.now() - start));
        this.lastLatencyMs = ms;
        this.emitStatus();
        return {
          ok: diag.writable,
          latencyMs: ms,
          socketConnected: true,
          statusText: 'Bot Online',
        };
      }
    }

    const localMs = Math.max(1, Math.round(performance.now() - start));
    this.lastLatencyMs = localMs;
    return {
      ok: diag.writable,
      latencyMs: localMs,
      socketConnected: false,
      statusText:
        this.status === 'waiting_pairing'
          ? 'Esperando código'
          : this.status === 'connecting'
          ? 'Conectando...'
          : 'Servidor listo',
    };
  }

  private renderCommandResponse(
    cmd: BotCommandRecord,
    context: {
      senderName: string;
      args: string;
      latencyMs: number;
    }
  ): string {
    const settings = sqliteStore.getSettings();
    const enabledCommands = sqliteStore
      .listCommands()
      .filter((c) => c.enabled)
      .sort((a, b) => a.trigger.localeCompare(b.trigger));

    const categoryTitles: Record<string, string> = {
      perfil: 'Perfil',
      bot: 'Bot',
      utilidades: 'Utilidades',
      moderacion: 'Moderación',
      general: 'General',
    };
    const grouped = new Map<string, BotCommandRecord[]>();
    for (const c of enabledCommands) {
      const cat = c.category || 'general';
      const arr = grouped.get(cat) || [];
      arr.push(c);
      grouped.set(cat, arr);
    }
    const commandListText = Array.from(grouped.entries())
      .map(([cat, list]) => {
        const title = categoryTitles[cat] || cat;
        const lines = list
          .map((c) => `  • ${settings.prefix}${c.trigger}${c.description ? ` — ${c.description}` : ''}`)
          .join('\n');
        return `[${title}]\n${lines}`;
      })
      .join('\n\n');

    const memMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
    const uptimeText = formatUptime((Date.now() - this.startedAt) / 1000);
    const timeText = new Date().toLocaleTimeString('es-ES', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });

    const replacements: Record<string, string> = {
      '{nombre}': context.senderName,
      '{bot}': settings.botName,
      '{prefijo}': settings.prefix,
      '{latencia}': String(context.latencyMs),
      '{hora}': timeText,
      '{uptime}': uptimeText,
      '{ram}': `${memMb} MB`,
      '{entorno}': `Node ${process.version} (${process.platform}/${process.arch})`,
      '{args}': context.args || '(sin argumentos)',
      '{lista_comandos}': commandListText || '(sin comandos activos)',
    };

    let output = cmd.response;
    for (const [token, val] of Object.entries(replacements)) {
      output = output.split(token).join(val);
    }
    return output;
  }

  private matchCommand(rawText: string): {
    cmd: BotCommandRecord;
    args: string;
  } | null {
    const settings = sqliteStore.getSettings();
    const trimmed = rawText.trim();
    if (!trimmed.startsWith(settings.prefix)) {
      return null;
    }

    const withoutPrefix = trimmed.slice(settings.prefix.length).trim();
    if (!withoutPrefix) return null;

    const firstSpace = withoutPrefix.search(/\s/);
    const rawTrigger = (firstSpace === -1 ? withoutPrefix : withoutPrefix.slice(0, firstSpace)).toLowerCase();
    const args = firstSpace === -1 ? '' : withoutPrefix.slice(firstSpace + 1).trim();

    const commands = sqliteStore.listCommands().filter((c) => c.enabled);

    // Exact trigger match first
    const exactMatch = commands.find((c) => c.trigger.toLowerCase() === rawTrigger);
    if (exactMatch) {
      return { cmd: exactMatch, args };
    }

    // Prefix match mode fallback
    const prefixMatch = commands.find(
      (c) => c.matchMode === 'prefix' && rawTrigger.startsWith(c.trigger.toLowerCase())
    );
    if (prefixMatch) {
      return { cmd: prefixMatch, args };
    }

    return null;
  }

  private async handleIncomingMessage(sock: WASocket, msg: any): Promise<void> {
    if (!msg || !msg.message || !msg.key) return;
    const remoteJid: string = msg.key.remoteJid || '';
    if (!remoteJid || remoteJid === 'status@broadcast') return;

    const msgId: string | undefined = msg.key.id;
    if (msgId && this.sentMessageIds.has(msgId)) {
      return;
    }

    const settings = sqliteStore.getSettings();
    if (msg.key.fromMe && !settings.replySelf) {
      return;
    }

    const body: string =
      msg.message.conversation ||
      msg.message.extendedTextMessage?.text ||
      msg.message.imageMessage?.caption ||
      msg.message.videoMessage?.caption ||
      '';

    if (!body || !body.trim().startsWith(settings.prefix)) return;

    const matched = this.matchCommand(body);
    if (!matched) return;

    const start = performance.now();
    const senderRaw = (msg.key.participant || remoteJid).split('@')[0].split(':')[0];
    const senderName = msg.pushName || `+${senderRaw}`;
    const currentLatency = this.lastLatencyMs ?? Math.max(1, Math.round(performance.now() - start));

    const replyText = this.renderCommandResponse(matched.cmd, {
      senderName,
      args: matched.args,
      latencyMs: currentLatency,
    });

    const sent = await sock.sendMessage(remoteJid, { text: replyText }, { quoted: msg });
    if (sent?.key?.id) {
      this.sentMessageIds.add(sent.key.id);
      if (this.sentMessageIds.size > 250) {
        const firstKey = this.sentMessageIds.values().next().value;
        if (firstKey) this.sentMessageIds.delete(firstKey);
      }
    }

    const elapsedMs = Math.max(1, Math.round(performance.now() - start));
    this.lastLatencyMs = elapsedMs;
    sqliteStore.incrementCommandUsage(matched.cmd.id);

    sqliteStore.addLog({
      level: 'command',
      source: 'whatsapp',
      command: `${settings.prefix}${matched.cmd.trigger}`,
      sender: `${senderName} (+${senderRaw})`,
      summary: `Ejecutado "${settings.prefix}${matched.cmd.trigger}" en ${elapsedMs} ms`,
      latencyMs: elapsedMs,
    });

    this.emitStatus();
  }

  async testCommandExecution(rawInput: string): Promise<{
    matched: boolean;
    command: string | null;
    output: string;
    latencyMs: number;
  }> {
    await this.init();
    const start = performance.now();
    const settings = sqliteStore.getSettings();
    const matched = this.matchCommand(rawInput);

    if (!matched) {
      const elapsed = Math.max(1, Math.round(performance.now() - start));
      return {
        matched: false,
        command: null,
        output: `No se encontró ningún comando activo que coincida con "${rawInput.trim()}". Asegúrate de usar el prefijo configurado (${settings.prefix}).`,
        latencyMs: elapsed,
      };
    }

    const liveLatency = this.lastLatencyMs ?? Math.max(1, Math.round(performance.now() - start));
    const output = this.renderCommandResponse(matched.cmd, {
      senderName: 'Administrador Panel',
      args: matched.args,
      latencyMs: liveLatency,
    });

    const elapsedMs = Math.max(1, Math.round(performance.now() - start));
    sqliteStore.incrementCommandUsage(matched.cmd.id);
    sqliteStore.addLog({
      level: 'command',
      source: 'panel',
      command: `${settings.prefix}${matched.cmd.trigger}`,
      sender: 'Simulador Panel',
      summary: `Prueba ejecutada para "${settings.prefix}${matched.cmd.trigger}"`,
      latencyMs: elapsedMs,
    });

    return {
      matched: true,
      command: `${settings.prefix}${matched.cmd.trigger}`,
      output,
      latencyMs: elapsedMs,
    };
  }
}

export const botManager = new BotManager();
