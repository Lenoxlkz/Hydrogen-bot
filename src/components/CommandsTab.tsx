import React, { useState, useMemo } from 'react';
import {
  Plus,
  Search,
  Play,
  Pencil,
  Trash2,
  X,
  Check,
  Terminal,
  Cpu,
  AlertTriangle,
} from 'lucide-react';
import type { BotCommandRecord } from '../types/bot';

interface CommandsTabProps {
  commands: BotCommandRecord[];
  prefix: '!' | '/';
  onCommandsChange: (next: BotCommandRecord[]) => void;
}

const TEMPLATE_VARIABLES = [
  { token: '{nombre}', label: 'Nombre' },
  { token: '{latencia}', label: 'Latencia ms' },
  { token: '{hora}', label: 'Hora' },
  { token: '{uptime}', label: 'Uptime' },
  { token: '{ram}', label: 'RAM Node' },
  { token: '{entorno}', label: 'Entorno' },
  { token: '{args}', label: 'Argumentos' },
  { token: '{lista_comandos}', label: 'Lista comandos' },
];

export const CommandsTab: React.FC<CommandsTabProps> = ({
  commands,
  prefix,
  onCommandsChange,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [testInput, setTestInput] = useState(`${prefix}ping`);
  const [testLoading, setTestLoading] = useState(false);
  const [testResult, setTestResult] = useState<{
    matched: boolean;
    command: string | null;
    output: string;
    latencyMs: number;
  } | null>(null);

  // Editor modal / drawer state
  const [editingCommand, setEditingCommand] = useState<Partial<BotCommandRecord> | null>(null);
  const [formTrigger, setFormTrigger] = useState('');
  const [formDescription, setFormDescription] = useState('');
  const [formResponse, setFormResponse] = useState('');
  const [formMatchMode, setFormMatchMode] = useState<'exact' | 'prefix'>('exact');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (c) =>
        c.trigger.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q) ||
        c.response.toLowerCase().includes(q)
    );
  }, [commands, searchQuery]);

  const systemCommands = filtered.filter((c) => c.type === 'system');
  const customCommands = filtered.filter((c) => c.type === 'custom');

  const openCreateModal = () => {
    setEditingCommand({});
    setFormTrigger('');
    setFormDescription('');
    setFormResponse('Hola {nombre}, respuesta desde tu servidor ({latencia} ms).');
    setFormMatchMode('exact');
    setFormError(null);
  };

  const openEditModal = (cmd: BotCommandRecord) => {
    setEditingCommand(cmd);
    setFormTrigger(cmd.trigger);
    setFormDescription(cmd.description);
    setFormResponse(cmd.response);
    setFormMatchMode(cmd.matchMode);
    setFormError(null);
  };

  const handleSaveCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSaving(true);

    try {
      const res = await fetch('/api/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingCommand?.id,
          trigger: formTrigger,
          description: formDescription,
          response: formResponse,
          matchMode: formMatchMode,
          enabled: editingCommand?.enabled !== false,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'No se pudo guardar el comando.');
      }
      if (data.commands) {
        onCommandsChange(data.commands);
      }
      setEditingCommand(null);
    } catch (err: any) {
      setFormError(err.message || 'Error guardando comando en SQLite.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (cmd: BotCommandRecord) => {
    try {
      const res = await fetch(`/api/commands/${cmd.id}/toggle`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !cmd.enabled }),
      });
      const data = await res.json();
      if (res.ok && data.commands) {
        onCommandsChange(data.commands);
      }
    } catch {
      // Ignore transient network error
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const res = await fetch(`/api/commands/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (res.ok && data.commands) {
        onCommandsChange(data.commands);
      }
    } finally {
      setDeletingId(null);
    }
  };

  const runCommandTest = async (rawInput: string) => {
    const trimmed = rawInput.trim();
    if (!trimmed) return;
    setTestInput(trimmed);
    setTestLoading(true);
    try {
      const res = await fetch('/api/commands/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: trimmed }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setTestResult({
          matched: Boolean(data.matched),
          command: data.command || null,
          output: data.output || '',
          latencyMs: Number(data.latencyMs || 1),
        });
        // Refresh usage counts
        const listRes = await fetch('/api/commands');
        const listData = await listRes.json();
        if (listData.commands) onCommandsChange(listData.commands);
      }
    } finally {
      setTestLoading(false);
    }
  };

  const renderCommandRow = (cmd: BotCommandRecord) => {
    const isConfirmingDelete = deletingId === cmd.id;

    return (
      <div
        key={cmd.id}
        className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-900/40 transition"
      >
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-2.5 flex-wrap">
            <code className="font-mono text-sm font-semibold text-[#2ee6a8]">
              {prefix}
              {cmd.trigger}
            </code>
            <span className="text-[11px] text-slate-400">
              {cmd.matchMode === 'prefix' ? 'Coincidencia por prefijo' : 'Palabra exacta'}
            </span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className="font-mono text-[11px] text-slate-400 tabular-nums">
              {cmd.usageCount} usos
            </span>
          </div>
          {cmd.description && (
            <p className="text-xs text-slate-300">{cmd.description}</p>
          )}
          <p className="text-[11px] font-mono text-slate-400 truncate max-w-2xl">
            {cmd.response}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
          <button
            type="button"
            onClick={() => runCommandTest(`${prefix}${cmd.trigger}`)}
            className="px-2.5 py-1.5 rounded-lg text-[11px] font-medium text-slate-300 hover:text-white bg-slate-900/80 border border-slate-800 hover:border-slate-700 transition flex items-center gap-1 cursor-pointer"
            title={`Probar ${prefix}${cmd.trigger}`}
          >
            <Play className="w-3 h-3 text-[#2ee6a8]" />
            <span>Probar</span>
          </button>

          <button
            type="button"
            onClick={() => openEditModal(cmd)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white bg-slate-900/80 border border-slate-800 hover:border-slate-700 transition cursor-pointer"
            title="Editar comando"
          >
            <Pencil className="w-3.5 h-3.5" />
          </button>

          {cmd.type === 'custom' && !isConfirmingDelete && (
            <button
              type="button"
              onClick={() => setDeletingId(cmd.id)}
              className="p-1.5 rounded-lg text-slate-400 hover:text-[#ff4d6a] bg-slate-900/80 border border-slate-800 hover:border-slate-700 transition cursor-pointer"
              title="Eliminar comando"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}

          {isConfirmingDelete && (
            <div className="flex items-center gap-1 bg-red-950/50 border border-[#ff4d6a]/40 rounded-lg px-2 py-1">
              <button
                type="button"
                onClick={() => handleDelete(cmd.id)}
                className="text-[11px] font-semibold text-[#ff4d6a] hover:underline cursor-pointer"
              >
                Borrar
              </button>
              <span className="text-slate-600">|</span>
              <button
                type="button"
                onClick={() => setDeletingId(null)}
                className="text-[11px] text-slate-300 hover:text-white cursor-pointer"
              >
                No
              </button>
            </div>
          )}

          <button
            type="button"
            role="switch"
            aria-checked={cmd.enabled}
            onClick={() => handleToggle(cmd)}
            className={`w-9 h-5 rounded-full transition-colors p-0.5 cursor-pointer ${
              cmd.enabled ? 'bg-[#2ee6a8]' : 'bg-slate-700'
            }`}
            title={cmd.enabled ? 'Desactivar comando' : 'Activar comando'}
          >
            <span
              className={`block w-4 h-4 rounded-full bg-[#06090e] transition-transform ${
                cmd.enabled ? 'translate-x-4' : 'translate-x-0'
              }`}
            />
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="w-full max-w-4xl mx-auto space-y-5">
      {/* Top Toolbar + Simulator */}
      <div className="bg-[#0b111a]/75 backdrop-blur-2xl border border-slate-700/60 rounded-3xl p-5 sm:p-6 shadow-[0_25px_60px_rgba(0,0,0,0.6)] space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-lg sm:text-xl font-bold text-white tracking-tight">
              Comandos del Bot WhatsApp
            </h1>
            <p className="text-xs text-slate-300 mt-0.5">
              Prefijo activo: <code className="font-mono text-[#2ee6a8] font-bold">{prefix}</code> · Almacenados localmente en SQLite.
            </p>
          </div>

          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-semibold bg-[#2ee6a8] text-[#06090e] hover:bg-[#2ee6a8]/90 transition shadow-[0_0_16px_rgba(46,230,168,0.2)] cursor-pointer shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>Nuevo comando</span>
          </button>
        </div>

        {/* Search + Quick Test Bar */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filtrar comandos por palabra o respuesta..."
              className="w-full bg-slate-950/80 border border-slate-800 rounded-xl pl-10 pr-3.5 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#dceaff]/50"
            />
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              runCommandTest(testInput);
            }}
            className="flex gap-2"
          >
            <input
              type="text"
              value={testInput}
              onChange={(e) => setTestInput(e.target.value)}
              placeholder={`Probar comando (ej. ${prefix}status)`}
              className="flex-1 bg-slate-950/80 border border-slate-800 rounded-xl px-3.5 py-2.5 text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-[#2ee6a8]"
            />
            <button
              type="submit"
              disabled={testLoading || !testInput.trim()}
              className="px-4 py-2.5 rounded-xl text-xs font-semibold bg-slate-900 border border-slate-700 hover:border-slate-600 text-[#dceaff] hover:text-white transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5 text-[#2ee6a8]" />
              <span>{testLoading ? 'Probando...' : 'Probar'}</span>
            </button>
          </form>
        </div>

        {/* Simulator Result Box */}
        {testResult && (
          <div className="p-4 rounded-2xl bg-slate-950/85 border border-slate-800 space-y-2">
            <div className="flex items-center justify-between text-[11px] font-mono">
              <span className={testResult.matched ? 'text-[#2ee6a8]' : 'text-amber-400'}>
                {testResult.matched
                  ? `Respuesta simulada para ${testResult.command}`
                  : 'Sin coincidencia'}
              </span>
              <span className="text-slate-400 tabular-nums">{testResult.latencyMs} ms</span>
            </div>
            <pre className="text-xs font-mono text-slate-200 whitespace-pre-wrap leading-relaxed">
              {testResult.output}
            </pre>
          </div>
        )}
      </div>

      {/* System Monitoring Commands */}
      <div className="bg-[#0b111a]/75 backdrop-blur-2xl border border-slate-700/60 rounded-3xl overflow-hidden shadow-[0_20px_50px_rgba(0,0,0,0.5)]">
        <div className="px-5 py-3.5 border-b border-slate-800/90 flex items-center justify-between bg-slate-950/50">
          <div className="flex items-center gap-2 text-xs font-semibold text-white">
            <Cpu className="w-4 h-4 text-[#dceaff]" />
            <span>Comandos de monitoreo y sistema</span>
          </div>
          <span className="text-[11px] font-mono text-slate-400 tabular-nums">
            {systemCommands.length} integrados
          </span>
        </div>
        <div className="divide-y divide-slate-800/70">
          {systemCommands.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400">
              Ningún comando de sistema coincide con la búsqueda.
            </div>
          ) : (
            systemCommands.map(renderCommandRow)
          )}
        </div>
      </div>

      {/* Custom User Commands */}
      <div className="bg-[#0b111a]/75 backdrop-blur-2xl border border-slate-700/60 rounded-3xl overflow-hidden shadow-[0_20px_50px_rgba(0,0,0,0.5)]">
        <div className="px-5 py-3.5 border-b border-slate-800/90 flex items-center justify-between bg-slate-950/50">
          <div className="flex items-center gap-2 text-xs font-semibold text-white">
            <Terminal className="w-4 h-4 text-[#2ee6a8]" />
            <span>Comandos personalizados</span>
          </div>
          <span className="text-[11px] font-mono text-slate-400 tabular-nums">
            {customCommands.length} creados
          </span>
        </div>
        <div className="divide-y divide-slate-800/70">
          {customCommands.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <p className="text-xs text-slate-300">
                No hay comandos personalizados que mostrar.
              </p>
              <button
                type="button"
                onClick={openCreateModal}
                className="text-xs text-[#2ee6a8] hover:underline cursor-pointer"
              >
                Crear mi primer comando personalizado
              </button>
            </div>
          ) : (
            customCommands.map(renderCommandRow)
          )}
        </div>
      </div>

      {/* Create / Edit Modal */}
      {editingCommand !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl bg-[#0b111a] border border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between bg-[#06090e]/70">
              <h2 className="text-sm font-semibold text-white">
                {editingCommand.id
                  ? `Editar comando ${prefix}${editingCommand.trigger}`
                  : 'Crear nuevo comando'}
              </h2>
              <button
                type="button"
                onClick={() => setEditingCommand(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveCommand} className="p-6 space-y-4 overflow-y-auto">
              {formError && (
                <div className="p-3 rounded-xl bg-red-950/40 border border-[#ff4d6a]/40 text-xs text-[#ff4d6a] flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-300 mb-1.5 block">
                    Palabra clave
                  </label>
                  <div className="flex rounded-xl bg-slate-950 border border-slate-700 focus-within:border-[#2ee6a8] overflow-hidden">
                    <span className="px-3 py-2.5 bg-slate-900 border-r border-slate-800 font-mono text-xs text-[#2ee6a8] font-bold">
                      {prefix}
                    </span>
                    <input
                      type="text"
                      value={formTrigger}
                      onChange={(e) => setFormTrigger(e.target.value.replace(/\s+/g, ''))}
                      disabled={editingCommand.type === 'system'}
                      placeholder="menu"
                      className="w-full bg-transparent px-3 py-2.5 text-xs font-mono text-white placeholder-slate-500 focus:outline-none disabled:opacity-60"
                      required
                    />
                  </div>
                </div>

                <div>
                  <label className="text-xs font-medium text-slate-300 mb-1.5 block">
                    Modo de coincidencia
                  </label>
                  <select
                    value={formMatchMode}
                    onChange={(e) => setFormMatchMode(e.target.value === 'prefix' ? 'prefix' : 'exact')}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2.5 text-xs text-white focus:outline-none focus:border-[#2ee6a8]"
                  >
                    <option value="exact">Palabra exacta</option>
                    <option value="prefix">Por prefijo inicial</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="text-xs font-medium text-slate-300 mb-1.5 block">
                  Descripción corta
                </label>
                <input
                  type="text"
                  value={formDescription}
                  onChange={(e) => setFormDescription(e.target.value)}
                  placeholder="Ej. Muestra horarios y servicios disponibles"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#2ee6a8]"
                />
              </div>

              <div>
                <label className="text-xs font-medium text-slate-300 mb-1.5 block">
                  Respuesta que enviará el bot
                </label>
                <textarea
                  rows={4}
                  value={formResponse}
                  onChange={(e) => setFormResponse(e.target.value)}
                  placeholder="Escribe el mensaje de respuesta..."
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 text-xs font-mono text-white placeholder-slate-500 focus:outline-none focus:border-[#2ee6a8]"
                  required
                />
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {TEMPLATE_VARIABLES.map((v) => (
                    <button
                      key={v.token}
                      type="button"
                      onClick={() => setFormResponse((prev) => `${prev}${prev.endsWith(' ') || prev === '' ? '' : ' '}${v.token}`)}
                      className="px-2 py-1 rounded-md text-[10px] font-mono bg-slate-900 border border-slate-800 hover:border-[#2ee6a8]/50 text-[#dceaff] hover:text-[#2ee6a8] transition cursor-pointer"
                      title={`Insertar ${v.token}`}
                    >
                      + {v.token}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingCommand(null)}
                  className="px-3.5 py-2 text-xs font-medium text-slate-400 hover:text-white cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-[#2ee6a8] text-[#06090e] hover:bg-[#2ee6a8]/90 transition cursor-pointer disabled:opacity-50"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{saving ? 'Guardando...' : 'Guardar en SQLite'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
