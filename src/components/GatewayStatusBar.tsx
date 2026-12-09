import React, { useState, useEffect, useCallback } from 'react';
import { RefreshCw, Activity, Check } from 'lucide-react';
import type { BotPublicStatus } from '../types/bot';

interface GatewayStatusBarProps {
  botStatus?: BotPublicStatus | null;
  className?: string;
}

export const GatewayStatusBar: React.FC<GatewayStatusBarProps> = ({
  botStatus,
  className = '',
}) => {
  const [isOnline, setIsOnline] = useState<boolean>(true);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [statusText, setStatusText] = useState<string>('Servidor listo');
  const [isTesting, setIsTesting] = useState<boolean>(false);
  const [lastChecked, setLastChecked] = useState<Date>(new Date());
  const [justTested, setJustTested] = useState<boolean>(false);

  const checkLatency = useCallback(async () => {
    setIsTesting(true);
    const startTime = performance.now();
    try {
      const res = await fetch('/api/bot/ping', {
        method: 'POST',
        cache: 'no-store',
      });
      const roundtripTime = Math.round(performance.now() - startTime);
      const data = await res.json();

      if (res.ok && data.ok) {
        setIsOnline(true);
        const measured = typeof data.latencyMs === 'number' && data.latencyMs > 0
          ? data.latencyMs
          : roundtripTime;
        setLatencyMs(measured);
        setStatusText(data.statusText || 'Servidor listo');
      } else {
        setIsOnline(false);
        setStatusText('Sin respuesta');
        setLatencyMs(null);
      }
    } catch {
      setIsOnline(false);
      setStatusText('Desconectado');
      setLatencyMs(null);
    } finally {
      setIsTesting(false);
      setLastChecked(new Date());
      setJustTested(true);
      setTimeout(() => setJustTested(false), 1800);
    }
  }, []);

  // Sync live status pushed from SSE
  useEffect(() => {
    if (!botStatus) return;
    if (botStatus.status === 'connected') {
      setIsOnline(true);
      setStatusText('Bot Online');
    } else if (botStatus.status === 'waiting_pairing') {
      setIsOnline(true);
      setStatusText('Esperando código');
    } else if (botStatus.status === 'connecting' || botStatus.status === 'pairing_device') {
      setIsOnline(true);
      setStatusText('Conectando...');
    } else if (botStatus.status === 'error') {
      setIsOnline(false);
      setStatusText('Error socket');
    } else {
      setIsOnline(true);
      setStatusText('SQLite listo');
    }

    if (typeof botStatus.lastLatencyMs === 'number') {
      setLatencyMs(botStatus.lastLatencyMs);
    }
  }, [botStatus]);

  useEffect(() => {
    checkLatency();
    const interval = setInterval(() => {
      checkLatency();
    }, 45000);
    return () => clearInterval(interval);
  }, [checkLatency]);

  const getLatencyColor = () => {
    if (latencyMs === null) return 'text-slate-500';
    if (latencyMs < 180) return 'text-[#2ee6a8]';
    if (latencyMs < 400) return 'text-amber-400';
    return 'text-[#ff4d6a]';
  };

  const isBotConnected = botStatus?.status === 'connected';

  return (
    <div
      className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#0b111a]/85 border border-slate-800/90 backdrop-blur-md text-xs select-none transition-all whitespace-nowrap shrink-0 ${className}`}
    >
      <div className="flex items-center gap-1.5 shrink-0">
        <span className="relative flex h-2 w-2">
          {isBotConnected ? (
            <>
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#2ee6a8] opacity-60" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-[#2ee6a8] shadow-[0_0_8px_rgba(46,230,168,0.9)]" />
            </>
          ) : isOnline ? (
            <span className="relative inline-flex rounded-full h-2 w-2 bg-[#dceaff]" />
          ) : (
            <span className="relative inline-flex rounded-full h-2 w-2 bg-[#ff4d6a]" />
          )}
        </span>
        <span
          className={`font-semibold ${
            !isOnline ? 'text-[#ff4d6a]' : isBotConnected ? 'text-[#2ee6a8]' : 'text-slate-200'
          }`}
        >
          {isTesting ? 'Midiendo...' : statusText}
        </span>
      </div>

      {latencyMs !== null && !isTesting && (
        <span
          className={`font-mono text-[11px] tabular-nums ${getLatencyColor()} flex items-center gap-1 border-l border-slate-800 pl-2`}
          title={`Latencia medida: ${latencyMs} ms`}
        >
          <Activity className="w-3 h-3 opacity-75" />
          <span>{latencyMs} ms</span>
        </span>
      )}

      <button
        type="button"
        onClick={checkLatency}
        disabled={isTesting}
        className={`p-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-800/80 transition active:scale-95 disabled:opacity-50 flex items-center justify-center cursor-pointer ${
          justTested ? 'text-[#2ee6a8]' : ''
        }`}
        title={`Probar latencia en tiempo real (última comprobación: ${lastChecked.toLocaleTimeString()})`}
        aria-label="Probar latencia del bot"
      >
        {justTested ? (
          <Check className="w-3.5 h-3.5 text-[#2ee6a8]" />
        ) : (
          <RefreshCw
            className={`w-3.5 h-3.5 ${isTesting ? 'animate-spin text-[#dceaff]' : ''}`}
          />
        )}
      </button>
    </div>
  );
};
