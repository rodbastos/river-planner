import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import App from '../App';
import { useAccess } from '../lib/access';
import { fetchSharedExpedition } from '../lib/expeditions';
import { getPackage } from '../lib/offline';
import { lastSessionUser, loadSession, setSessionUser, useStore } from '../store';

/**
 * /e/:id — uma interface de mapa para autores e visitantes.
 * Quem é dono (e tem convite aprovado) edita o documento original; demais
 * pessoas abrem em leitura com a opção de duplicar. Sem rede, resolve a
 * cópia local baixada antes de declarar o link quebrado.
 */
export default function ExpeditionEntry() {
  const { id } = useParams<{ id: string }>();
  const { user, loading, invite } = useAccess();
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing'>('loading');
  const name = useStore(s => s.expedition?.name);

  useEffect(() => {
    document.title = name ? `${name} · Ygar.app` : 'Ygar.app';
  }, [name]);

  useEffect(() => {
    if (loading || !id) return;
    setSessionUser(user?.uid ?? null);
    // Visitante sem conta ou sem sessão de edição neste navegador abre o link
    // direto no mapa — sidebar e gráfico ficam fechados até ele abrir na TopBar.
    const clean = (editable: boolean) => !editable && (!user || !loadSession());
    let live = true;
    setStatus('loading');
    (async () => {
      try {
        const exp = await fetchSharedExpedition(id);
        if (!live) return;
        const editable = exp.mine && invite === 'approved';
        useStore.getState().loadDoc(exp, { editable, clean: clean(editable) });
        setStatus('ready');
      } catch {
        // Sem resposta (modo avião, queda de rede): tenta a cópia baixada
        // desta conta — ou da última sessão autorizada neste navegador —
        // antes de declarar o link quebrado.
        const pkgUid = user?.uid ?? lastSessionUser();
        const pkg = pkgUid ? await getPackage(pkgUid, id) : null;
        if (!live) return;
        if (pkg) {
          const editable = !!user && invite === 'approved' && pkg.uid === user.uid;
          useStore.getState().loadDoc(pkg.payload, { editable, hydro: pkg.hydro, clean: clean(editable) });
          setStatus('ready');
        } else {
          setStatus('missing');
        }
      }
    })();
    return () => { live = false; };
  }, [id, loading, user?.uid, invite]);

  // Troca de expedição: limpa o mapa da anterior enquanto a nova carrega —
  // nunca mostra o traçado errado nem a visão anterior.
  useEffect(() => () => {
    const st = useStore.getState();
    if (st.expedition && st.expedition.id !== id) st.clearAll();
  }, [id]);

  if (loading || status === 'loading') {
    return <main className="home"><p role="status">Abrindo rota…</p></main>;
  }
  if (status === 'missing') {
    return <main className="home"><div className="home-card">
      <h1>Rota não encontrada</h1>
      <p>O link pode ter sido removido ou digitado errado. Se você baixou esta
        rota neste aparelho, entre com a mesma conta para abrir a cópia
        offline.</p>
      <Link className="btn" to="/">Ir para a página inicial</Link>
    </div></main>;
  }
  return <App />;
}
