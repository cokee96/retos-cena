import { useStore } from '../store';

const MEDALS = ['🥇', '🥈', '🥉'];

function Award({ emoji, title, name, detail }) {
  if (!name) return null;
  return (
    <div className="card bg-white/5 flex items-center gap-3 py-3">
      <div className="text-3xl w-10 text-center">{emoji}</div>
      <div>
        <p className="text-white/40 text-xs uppercase tracking-wide">{title}</p>
        <p className="font-bold">{name}</p>
        {detail && <p className="text-white/40 text-xs">{detail}</p>}
      </div>
    </div>
  );
}

function topBy(ranking, field) {
  if (!ranking.length) return null;
  const max = Math.max(...ranking.map(p => p[field] ?? 0));
  if (max === 0) return null;
  const winner = ranking.find(p => (p[field] ?? 0) === max);
  return { name: winner.name, value: max };
}

export default function Ranking() {
  const { ranking, clearSession } = useStore();

  function playAgain() {
    clearSession();
    window.location.reload();
  }

  if (!ranking || ranking.length === 0) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="text-center space-y-4">
          <div className="text-5xl">🏁</div>
          <h1 className="text-3xl font-black">¡Partida terminada!</h1>
          <button className="btn-primary mt-6" onClick={playAgain}>Jugar de nuevo</button>
        </div>
      </div>
    );
  }

  const mvp = topBy(ranking, 'completed');
  const mostDrinks = topBy(ranking, 'drinks');
  const mostReceived = topBy(ranking, 'challengesReceived');
  const mostDenounces = topBy(ranking, 'denouncesMade');
  const bestDenouncer = topBy(ranking, 'denouncesCorrect');
  const worstDenouncer = topBy(ranking, 'denouncesFailed');

  return (
    <div className="min-h-screen flex flex-col p-6 max-w-sm mx-auto pb-10">
      <div className="text-center space-y-2 py-6">
        <div className="text-5xl">🏆</div>
        <h1 className="text-3xl font-black">Ranking Final</h1>
      </div>

      {/* Awards */}
      <div className="space-y-2 mb-6">
        <p className="text-white/40 text-xs uppercase tracking-widest mb-3">Premios de la noche</p>
        <Award emoji="⭐" title="Jugador del año" name={mvp?.name} detail={`${mvp?.value} retos completados`} />
        <Award emoji="🍺" title="Aguante sidrero" name={mostDrinks?.name} detail={`${mostDrinks?.value} tragos`} />
        <Award emoji="🎯" title="El objetivo favorito" name={mostReceived?.name} detail={`Le hicieron ${mostReceived?.value} retos`} />
        <Award emoji="🚨" title="El más chivato" name={mostDenounces?.name} detail={`${mostDenounces?.value} denuncias`} />
        <Award emoji="🕵️" title="Inspector de élite" name={bestDenouncer?.name} detail={`${bestDenouncer?.value} denuncias correctas`} />
        <Award emoji="💸" title="Peor detective" name={worstDenouncer?.name} detail={`${worstDenouncer?.value} denuncias falladas`} />
      </div>

      {/* Full ranking */}
      <p className="text-white/40 text-xs uppercase tracking-widest mb-3">Clasificación</p>
      <div className="space-y-3">
        {ranking.map((player, i) => (
          <div key={player.name} className="card flex items-center gap-4">
            <span className="text-2xl w-8 text-center">{MEDALS[i] || `${i + 1}`}</span>
            <div className="flex-1">
              <p className="font-bold text-lg">{player.name}</p>
              <div className="flex gap-3 text-sm text-white/50 mt-1 flex-wrap">
                <span>✅ {player.completed}</span>
                <span>🍺 {player.drinks}</span>
                <span title="Retos recibidos">🎯 {player.challengesReceived}</span>
                <span title="Denuncias hechas / correctas / falladas">
                  🚨 {player.denouncesMade} ({player.denouncesCorrect}✓ {player.denouncesFailed}✗)
                </span>
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="pt-6">
        <button className="btn-primary" onClick={playAgain}>
          Jugar de nuevo
        </button>
      </div>
    </div>
  );
}
