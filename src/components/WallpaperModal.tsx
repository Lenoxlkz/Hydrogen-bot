import React, { useState, useEffect } from 'react';
import {
  X,
  Image as ImageIcon,
  Check,
  Trash2,
  RotateCcw,
  Sparkles,
  Smartphone,
} from 'lucide-react';

export type BackgroundFormat = '9:16';

interface WallpaperModalProps {
  isOpen: boolean;
  onClose: () => void;
  rawBgUrl: string;
  currentBgUrl: string;
  currentFormat?: BackgroundFormat;
  onSaveBg: (rawUrl: string, resolvedUrl: string, format: BackgroundFormat) => void;
  onRemoveBg: () => void;
}

export const WallpaperModal: React.FC<WallpaperModalProps> = ({
  isOpen,
  onClose,
  rawBgUrl,
  currentBgUrl,
  onSaveBg,
  onRemoveBg,
}) => {
  const [inputUrl, setInputUrl] = useState(rawBgUrl || currentBgUrl);
  const [resolvedUrl, setResolvedUrl] = useState(currentBgUrl);
  const [isResolving, setIsResolving] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);

  // Sync state when modal opens
  useEffect(() => {
    if (isOpen) {
      setInputUrl(rawBgUrl || currentBgUrl || '');
      setResolvedUrl(currentBgUrl || '');
      setResolveError(null);
    }
  }, [isOpen, rawBgUrl, currentBgUrl]);

  // When inputUrl changes, if it's a pin.it link, resolve it automatically
  useEffect(() => {
    if (!inputUrl) {
      setResolvedUrl('');
      setResolveError(null);
      setIsResolving(false);
      return;
    }

    const trimmed = inputUrl.trim();

    // If it's a Pinterest share link (pin.it/...) or pinterest.com/pin/...
    if (trimmed.includes('pin.it') || trimmed.includes('pinterest.')) {
      setIsResolving(true);
      setResolveError(null);

      const controller = new AbortController();
      const timer = setTimeout(async () => {
        try {
          const res = await fetch(`/api/wallpaper/resolve?url=${encodeURIComponent(trimmed)}`, {
            signal: controller.signal,
          });
          const data = await res.json();
          if (data.success && data.imageUrl) {
            setResolvedUrl(data.imageUrl);
          } else {
            setResolveError(data.error || 'No se pudo extraer la imagen del enlace.');
          }
        } catch (err: any) {
          if (err.name !== 'AbortError') {
            setResolveError('Error al procesar el enlace de Pinterest.');
          }
        } finally {
          setIsResolving(false);
        }
      }, 300);

      return () => {
        clearTimeout(timer);
        controller.abort();
      };
    } else {
      // Direct image URL
      setResolvedUrl(trimmed);
      setResolveError(null);
      setIsResolving(false);
    }
  }, [inputUrl]);

  if (!isOpen) return null;

  const handleApply = () => {
    if (!inputUrl.trim() && !resolvedUrl) {
      onRemoveBg();
      onClose();
      return;
    }
    onSaveBg(inputUrl.trim(), resolvedUrl || inputUrl.trim(), '9:16');
    onClose();
  };

  const handleRemove = () => {
    setInputUrl('');
    setResolvedUrl('');
    onRemoveBg();
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="relative w-full max-w-lg rounded-2xl bg-[#0b111a] border border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-800/80 flex items-center justify-between bg-[#06090e]/60">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-slate-900 border border-[#dceaff]/30 flex items-center justify-center text-[#dceaff]">
              <ImageIcon className="w-3.5 h-3.5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-white">
                Fondo de pantalla personalizado
              </h3>
              <p className="text-[11px] text-slate-400">
                Formato 9:16 vertical para pins de Pinterest y fotos retrato
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-slate-800 transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-5 overflow-y-auto">
          {/* URL Input */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-medium text-slate-300">
                Enlace de la imagen o de Pinterest (pin.it):
              </label>
              <span className="text-[10px] font-mono text-[#2ee6a8] bg-[#2ee6a8]/10 px-1.5 py-0.5 rounded border border-[#2ee6a8]/20">
                Soporte nativo pin.it
              </span>
            </div>

            <input
              type="url"
              value={inputUrl}
              onChange={(e) => setInputUrl(e.target.value)}
              placeholder="https://pin.it/1J6gL8KK8 o https://i.pinimg.com/..."
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#2ee6a8] font-mono"
              autoFocus
            />

            <p className="mt-1.5 text-[11px] text-slate-400">
              💡 Puedes pegar directamente enlaces cortos tipo <code className="text-[#dceaff]">https://pin.it/XXXXXX</code>. El servidor extraerá la imagen automáticamente en alta calidad.
            </p>
          </div>

          {/* Formato 9:16 Indicator */}
          <div className="flex items-center gap-3 p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs">
            <div className="p-2 rounded-lg bg-[#2ee6a8]/10 text-[#2ee6a8] shrink-0">
              <Smartphone className="w-4 h-4" />
            </div>
            <div className="flex-1">
              <div className="font-semibold text-white flex items-center gap-2">
                <span>Formato 9:16 (Vertical)</span>
                <span className="text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded bg-[#2ee6a8]/20 text-[#2ee6a8] border border-[#2ee6a8]/30">
                  Activo
                </span>
              </div>
              <div className="text-[11px] text-slate-400">
                Ajustado con proporción vertical nativa para pins de Pinterest y fotos sin recortes.
              </div>
            </div>
          </div>

          {/* Resolving indicator */}
          {isResolving && (
            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-center gap-2 text-xs text-[#dceaff]">
              <RotateCcw className="w-4 h-4 animate-spin text-[#dceaff]" />
              <span>Extrayendo imagen desde Pinterest...</span>
            </div>
          )}

          {/* Resolve Error */}
          {resolveError && (
            <div className="p-3 rounded-xl bg-red-950/40 border border-[#ff4d6a]/40 text-xs text-[#ff4d6a]">
              {resolveError}
            </div>
          )}

          {/* Preview Container strictly 9:16 */}
          {resolvedUrl && !isResolving && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
                <span>Previsualización vertical 9:16:</span>
                <span className="text-[#2ee6a8]">✓ Imagen lista</span>
              </div>

              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-center min-h-[160px] overflow-hidden">
                <div className="relative rounded-xl overflow-hidden border border-slate-700 shadow-xl w-28 aspect-[9/16]">
                  <img
                    src={resolvedUrl}
                    alt="Wallpaper preview"
                    className="w-full h-full object-cover"
                    onError={() => setResolveError('No se pudo renderizar la imagen.')}
                  />
                  <div className="absolute inset-0 bg-black/20" />
                </div>
              </div>
            </div>
          )}

          {/* Persistence policy info */}
          <div className="p-3 rounded-xl bg-slate-900/60 border border-slate-800/80 text-[11px] text-slate-400 space-y-1">
            <div className="flex items-center gap-1.5 text-slate-300 font-medium">
              <Sparkles className="w-3.5 h-3.5 text-[#2ee6a8]" />
              <span>Regla de persistencia configurada:</span>
            </div>
            <p>
              • <strong>Por defecto:</strong> El sitio inicia limpio sin fondo.
            </p>
            <p>
              • <strong>Al añadir una imagen:</strong> Permanece guardada en la caché local del navegador. Al recargar la página o volver a entrar, la web re-renderiza automáticamente la imagen usando tu misma URL.
            </p>
          </div>
        </div>

        {/* Footer */}
        <div className="p-4 px-6 border-t border-slate-800/80 bg-[#06090e]/80 flex items-center justify-between">
          {currentBgUrl ? (
            <button
              onClick={handleRemove}
              className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-[#ff4d6a] transition"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Quitar fondo</span>
            </button>
          ) : (
            <div />
          )}

          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              className="px-3.5 py-2 text-xs font-medium text-slate-400 hover:text-white transition"
            >
              Cancelar
            </button>
            <button
              onClick={handleApply}
              disabled={isResolving || (!inputUrl.trim() && !resolvedUrl)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[#dceaff] text-[#06090e] hover:bg-white disabled:opacity-50 transition shadow-[0_0_12px_rgba(220,234,255,0.2)] active:scale-95"
            >
              <Check className="w-3.5 h-3.5" />
              <span>Guardar y aplicar</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
