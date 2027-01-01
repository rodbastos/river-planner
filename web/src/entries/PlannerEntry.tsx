import { useEffect } from 'react';
import { Navigate } from 'react-router-dom';
import App from '../App';
import { useAccess } from '../lib/access';
import { setSessionUser, useStore } from '../store';

/**
 * /app — planejador para contas aprovadas. Visitante ou conta sem convite
 * volta para a home (com `replace`, sem histórico). O editor pode criar
 * uma expedição nova antes de existir ID; o primeiro salvamento troca a
 * URL para /e/{id}.
 */
export default function PlannerEntry() {
  const { user, loading, invite } = useAccess();

  useEffect(() => {
    if (user) setSessionUser(user.uid);
  }, [user]);

  useEffect(() => {
    // Navegação para /app com doc de terceiros aberto: sai do modo leitura.
    const st = useStore.getState();
    if (st.readOnly) st.clearAll();
  }, []);

  if (loading) return <main className="home"><p role="status">Verificando acesso…</p></main>;
  if (!user || invite !== 'approved') return <Navigate to="/" replace />;
  return <App />;
}
