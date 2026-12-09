import React, { useEffect, useRef, useState } from 'react';
import { Copy, Check, Clock, ShieldCheck } from 'lucide-react';

interface OrbitPairingDisplayProps {
  pairingCode: string;
  status: 'creating' | 'generating_code' | 'waiting_pairing' | 'pairing_device' | 'completed' | 'error' | 'expired';
  timeLeft: number;
  maskedPhone?: string;
  displayPhone?: string;
  onEditPhone?: () => void;
  onCopy: () => void;
  copied: boolean;
}

const WIND_UP_BRAKE = 'cubic-bezier(0.16, 1, 0.3, 1)';

export const OrbitPairingDisplay: React.FC<OrbitPairingDisplayProps> = ({
  pairingCode,
  status,
  timeLeft,
  maskedPhone,
  displayPhone,
  onEditPhone,
  onCopy,
  copied,
}) => {
  const orbitRef = useRef<HTMLDivElement>(null);
  const hubRef = useRef<HTMLSpanElement>(null);
  const slotRefs = useRef<(HTMLLabelElement | null)[]>([]);
  const [activeTab, setActiveTab] = useState<'slots' | 'orbit'>('slots');

  // Clean code without hyphen for array mapping (8 characters)
  const rawCode = pairingCode.replace(/[^A-Za-z0-9]/g, '').padEnd(8, '•');
  const codeChars = rawCode.slice(0, 8).split('');

  // Format mm:ss
  const mins = Math.floor(timeLeft / 60);
  const secs = timeLeft % 60;
  const timeFormatted = `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;

  // Orbital kinetic animation: "never SAMPLE a turn-move; the origin to the hub and a plain rotate() draws an exact circle"
  const triggerOrbitalCollapse = () => {
    if (!orbitRef.current || !hubRef.current) return;

    const orbitRect = orbitRef.current.getBoundingClientRect();
    const hubRect = hubRef.current.getBoundingClientRect();

    const hubX = hubRect.left + hubRect.width / 2 - orbitRect.left;
    const hubY = hubRect.top + hubRect.height / 2 - orbitRect.top;

    slotRefs.current.forEach((slot, index) => {
      if (!slot) return;
      const slotRect = slot.getBoundingClientRect();
      const slotCenterX = slotRect.left + slotRect.width / 2 - orbitRect.left;
      const slotCenterY = slotRect.top + slotRect.height / 2 - orbitRect.top;

      const dx = slotCenterX - hubX;
      const dy = slotCenterY - hubY;

      // Set transform origin exactly to the hub
      slot.style.transformOrigin = `${hubX}px ${hubY}px`;

      // 450deg sweep with wind up brake easing
      slot.animate(
        [
          { transform: `rotate(0deg) translate(${dx}px, ${dy}px)` },
          { transform: `rotate(${360 + index * 45}deg) translate(${dx}px, ${dy}px)` },
        ],
        {
          duration: 800,
          easing: WIND_UP_BRAKE,
        }
      );
    });
  };

  useEffect(() => {
    if (pairingCode && pairingCode.length >= 4) {
      triggerOrbitalCollapse();
    }
  }, [pairingCode, status]);

  const isCompleted = status === 'completed';
  const isError = status === 'error' || status === 'expired';

  const verdictClass = isCompleted ? 'verdict-ok' : isError ? 'verdict-bad' : '';

  return (
    <div className="space-y-6">
      {/* Orbital Arena */}
      <div className="relative py-2">
        <div ref={orbitRef} className="orbit select-none">
          {/* Svg dotted track: dotted on purpose: a solid ring at this size reads as a loading spinner */}
          <svg className="orbit_ring" viewBox="0 0 200 200">
            {/* Outer dotted orbit */}
            <circle
              className={`orbit_path ${status === 'waiting_pairing' || status === 'pairing_device' ? 'active' : ''} ${verdictClass}`}
              cx="100"
              cy="100"
              r="75"
              vectorEffect="non-scaling-stroke"
            />
            {/* Inner primary orbit r=50 */}
            <circle
              className={`orbit_path ${status === 'pairing_device' ? 'active' : ''} ${verdictClass}`}
              cx="100"
              cy="100"
              r="50"
              vectorEffect="non-scaling-stroke"
            />
          </svg>

          {/* The hub: point of light, attention is light; colour is reserved for verdicts */}
          <span
            ref={hubRef}
            className={`orbit_hub ${isCompleted ? 'verdict-ok' : isError ? 'verdict-bad' : ''}`}
            title="Orbit Hub"
          />

          {/* Four orbital points collapsing onto the track */}
          {[0, 1, 2, 3].map((quad, idx) => {
            const angle = (idx * 90) * (Math.PI / 180);
            const radius = 50;
            const x = 100 + radius * Math.cos(angle);
            const y = 100 + radius * Math.sin(angle);
            const char = codeChars[idx] || '•';

            return (
              <div
                key={`quad-${idx}`}
                className="absolute flex items-center justify-center pointer-events-none transition-all duration-500"
                style={{
                  left: `${x}px`,
                  top: `${y}px`,
                  transform: 'translate(-50%, -50%)',
                }}
              >
                <div
                  className={`w-6 h-6 rounded-md bg-slate-900/90 border border-slate-700/60 flex items-center justify-center font-mono text-[11px] font-bold ${
                    isCompleted
                      ? 'text-[#2ee6a8] border-[#2ee6a8]/50 shadow-[0_0_10px_rgba(46,230,168,0.3)]'
                      : isError
                      ? 'text-[#ff4d6a] border-[#ff4d6a]/50'
                      : 'text-[#dceaff] shadow-[0_0_8px_rgba(220,234,255,0.2)]'
                  }`}
                >
                  {char}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Header & Subtitle matching WhatsApp Web */}
      <div className="text-center space-y-1">
        <h2 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
          Ingresa el código en el teléfono
        </h2>
        <p className="text-xs sm:text-sm text-slate-400">
          Vinculando la cuenta de WhatsApp{' '}
          <strong className="text-white font-mono">{displayPhone || maskedPhone || 'tu número'}</strong>
          {onEditPhone && (
            <button
              type="button"
              onClick={onEditPhone}
              className="ml-1.5 text-[#2ee6a8] hover:underline font-normal cursor-pointer"
            >
              (editar)
            </button>
          )}
        </p>
      </div>

      {/* Slots display: 8 characters split in 4 and 4 */}
      <div className="space-y-4">
        {/* 8 slot inputs container with one-time-code attributes */}
        <div className="flex items-center justify-center gap-2 sm:gap-3 p-3 sm:p-4 rounded-2xl bg-black/40 border border-slate-800/80 shadow-inner">
          {/* First four digits */}
          <div className="flex items-center gap-1.5 sm:gap-2">
            {codeChars.slice(0, 4).map((char, index) => (
              <label
                key={`slot-${index}`}
                ref={(el) => {
                  slotRefs.current[index] = el;
                }}
                className="w-9 h-12 sm:w-12 sm:h-14 rounded-xl bg-white text-slate-900 border border-slate-300 shadow-lg flex items-center justify-center font-mono text-xl sm:text-2xl font-black cursor-pointer select-all transition hover:scale-105 active:scale-95"
                onClick={onCopy}
                title="Toca para copiar código"
              >
                <input
                  type="text"
                  readOnly
                  value={char}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  className="sr-only"
                />
                <span className="leading-none">
                  {char}
                </span>
              </label>
            ))}
          </div>

          {/* Hyphen divider */}
          <div className="text-slate-400 font-mono text-2xl font-bold px-1 select-none">
            -
          </div>

          {/* Second four digits */}
          <div className="flex items-center gap-1.5 sm:gap-2">
            {codeChars.slice(4, 8).map((char, index) => {
              const realIndex = index + 4;
              return (
                <label
                  key={`slot-${realIndex}`}
                  ref={(el) => {
                    slotRefs.current[realIndex] = el;
                  }}
                  className="w-9 h-12 sm:w-12 sm:h-14 rounded-xl bg-white text-slate-900 border border-slate-300 shadow-lg flex items-center justify-center font-mono text-xl sm:text-2xl font-black cursor-pointer select-all transition hover:scale-105 active:scale-95"
                  onClick={onCopy}
                  title="Toca para copiar código"
                >
                  <input
                    type="text"
                    readOnly
                    value={char}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    className="sr-only"
                  />
                  <span className="leading-none">
                    {char}
                  </span>
                </label>
              );
            })}
          </div>
        </div>

        {/* Action button & countdown */}
        <div className="flex items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={onCopy}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-slate-900 border border-slate-700/80 hover:border-slate-600 text-slate-200 transition active:scale-95 shadow-sm"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-[#2ee6a8]" />
                <span className="text-[#2ee6a8] font-mono">¡Copiado!</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5 text-slate-400" />
                <span>Copiar código</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={triggerOrbitalCollapse}
            className="text-[11px] text-slate-500 hover:text-[#dceaff] transition font-mono"
            title="Animar órbita"
          >
            Re-orbitar
          </button>
        </div>

        {/* Expiration timer */}
        <div className="flex items-center justify-center gap-1.5 text-xs text-slate-400 font-mono pt-1">
          <Clock className="w-3.5 h-3.5 text-slate-500" />
          <span>Expira en {timeFormatted}</span>
        </div>
      </div>

      {/* Instructions list */}
      <div className="p-4 rounded-xl bg-slate-950/80 border border-slate-800 text-xs text-slate-300 space-y-2">
        <div className="font-semibold text-white flex items-center justify-between">
          <span>Pasos en WhatsApp:</span>
          {maskedPhone && <span className="font-mono text-[11px] text-slate-400">{maskedPhone}</span>}
        </div>
        <ol className="space-y-1.5 text-slate-300">
          <li className="flex items-center gap-2">
            <span className="w-4 h-4 rounded-full bg-slate-800 text-slate-300 flex items-center justify-center text-[10px] font-mono font-bold">
              1
            </span>
            <span>Abre WhatsApp → Dispositivos vinculados</span>
          </li>
          <li className="flex items-center gap-2">
            <span className="w-4 h-4 rounded-full bg-slate-800 text-slate-300 flex items-center justify-center text-[10px] font-mono font-bold">
              2
            </span>
            <span>Toca <strong>«Vincular con número de teléfono»</strong></span>
          </li>
          <li className="flex items-center gap-2">
            <span className="w-4 h-4 rounded-full bg-slate-800 text-slate-300 flex items-center justify-center text-[10px] font-mono font-bold">
              3
            </span>
            <span>Introduce los 8 dígitos mostrados arriba</span>
          </li>
        </ol>
      </div>
    </div>
  );
};
