import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { CircleUserRound, Waves } from 'lucide-react';
import { GoogleAuthProvider, signInWithPopup } from 'firebase/auth';
import { auth } from '../lib/firebase';
import { useAccess } from '../lib/access';

/**
 * Home pública do Ygara: apresentação e entrada com Google. Cadastro é
 * aberto — qualquer conta Google com e-mail verificado entra direto no
 * planejador. O mesmo texto está pré-renderizado no index.html.
 */
export default function HomeEntry() {
  const { user, loading, invite } = useAccess();
  const [busy, setBusy] = useState(false);

  if (!loading && user && invite === 'approved') {
    return <Navigate to="/app" replace />;
  }

  async function signIn() {
    if (!auth || busy) return;
    setBusy(true);
    try { await signInWithPopup(auth, new GoogleAuthProvider()); }
    catch { /* popup fechado */ }
    finally { setBusy(false); }
  }

  return <main className="home">
    <div className="home-card">
      <div className="brand"><Waves /><span>Y<strong>gara</strong></span></div>
      <h1>Planeje e navegue expedições nos rios do Brasil</h1>
      <p>
        O Ygara monta o traçado da sua descida ou subida pela rede hidrográfica
        da ANA (BHO6), estima o perfil de elevação e a declividade trecho a
        trecho, registra corredeiras, acampamentos e pontos de apoio como
        marcadores e compartilha tudo por um link — pronto para abrir offline
        e acompanhar o GPS no rio.
      </p>
      <ul className="home-feats">
        <li>Traçado automático pela BHO6 com ajuste pelo OpenStreetMap</li>
        <li>Perfil de elevação, declividade e telemetria das estações da ANA</li>
        <li>Marcadores, fotos e exportação KML para o GPS da embarcação</li>
        <li>Link de leitura para quem vai junto — e cópia própria com um toque</li>
        <li>Pacote offline e posição no mapa mesmo sem sinal no rio</li>
      </ul>
      {loading ? <p role="status">Verificando sessão…</p> : <>
        {!user && <button className="primary" disabled={busy} onClick={() => void signIn()}>
          <CircleUserRound />Entrar com Google
        </button>}
        {user && invite !== 'approved' &&
          <p role="alert">Sua conta Google precisa de um e-mail verificado para usar o Ygara.</p>}
      </>}
      <p className="muted">
        Recebeu o link de uma expedição? Abra-o direto — dá para explorar o
        mapa, o perfil e os marcadores sem entrar.
      </p>
    </div>
  </main>;
}
