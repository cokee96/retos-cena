import { useState } from 'react';
import { socket } from '../socket';
import { useStore } from '../store';

export default function Reconnect() {
  const { roomCode, playerName, clearSession } = useStore();
  const [code, setCode] = useState(roomCode || '');
  const [name, setName] = useState(playerName || '');
  const [loading, setLoading] = useState(false);

  function handleRejoin(e) {
    e.preventDefault();
    if (!code.trim() || !name.trim()) return;
    setLoading(true);
    socket.emit('rejoin_room', { code: code.trim().toUpperCase(), name: name.trim() });
    setTimeout(() => setLoading(false), 3000);
  }

  return (
    <div className="min-h-screen flex flex-col items-center justify-center p-6 max-w-sm mx-auto">
      <div className="text-center space-y-2 mb-8">
        <div className="text-5xl">🔌</div>
        <h1 className="text-2xl font-bold">Sesión perdida</h1>
        <p className="text-white/50 text-sm">
          El servidor se reinició. Dinos quién eres para volverte a unir.
        </p>
      </div>

      <form onSubmit={handleRejoin} className="w-full space-y-4">
        <div>
          <label className="text-white/50 text-xs uppercase tracking-widest block mb-1.5">
            Código de sala
          </label>
          <input
            className="w-full bg-white/5 border border-white/10 rounded-2xl px-4 py-3 text-white text-lg font-mono uppercase tracking-widest text-center focus:outline-none focus:border-accent"
            value={code}
            onChange={e => setCode(e.target.value.toUpperCase().slice(0, 4))}
            placeholder="ABCD"
            maxLength={4}
          />
        </div>

        <div>
          <label className="text-white/50 text-xs uppercase tracking-widest block mb-1.5">
            Tu nombre en la partida
          </label>
          <input
            className="w-full bg-white/5 border border-white/10 rounded-2xl px-4 py-3 text-white focus:outline-none focus:border-accent"
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder="Como te pusiste al entrar"
            maxLength={20}
          />
        </div>

        <button
          type="submit"
          disabled={loading || !code.trim() || !name.trim()}
          className="btn-primary"
        >
          {loading ? 'Conectando...' : '🔄 Volver a unirse'}
        </button>
      </form>

      <button
        className="mt-6 text-white/30 text-sm hover:text-white/60 transition-colors"
        onClick={clearSession}
      >
        Empezar de nuevo
      </button>
    </div>
  );
}
