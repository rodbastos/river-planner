import { useEffect, useRef, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { Check, Download, Globe } from 'lucide-react';
import { GoogleAuthProvider, signInWithPopup } from 'firebase/auth';
import { auth } from '../lib/firebase';
import { useAccess } from '../lib/access';
import Logo from '../components/Logo';
import Landscape from '../components/Landscape';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

// iOS/iPadOS nunca disparam beforeinstallprompt — a instalação é manual.
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
  (/mac/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

/**
 * Home pública do Ygara: apresentação e escolha entre usar no navegador
 * (entrada com Google — cadastro aberto a qualquer e-mail verificado) ou
 * instalar como app (PWA). O mesmo texto está pré-renderizado no index.html.
 */
export default function HomeEntry() {
  const { user, loading, invite } = useAccess();
  const [busy, setBusy] = useState(false);
  const deferred = useRef<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(false);
  const [installTip, setInstallTip] = useState(false);

  useEffect(() => {
    const standalone = matchMedia('(display-mode: standalone)').matches ||
      (navigator as { standalone?: boolean }).standalone === true;
    if (standalone) setInstalled(true);
    const onPrompt = (e: Event) => {
      e.preventDefault();
      deferred.current = e as BeforeInstallPromptEvent;
    };
    const onDone = () => { setInstalled(true); deferred.current = null; };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onDone);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onDone);
    };
  }, []);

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

  // Com prompt nativo disponível abre a caixa de instalação do navegador;
  // sem ele (iOS, Firefox, prompt já recusado) mostra o passo a passo.
  async function install() {
    const ev = deferred.current;
    if (!ev) { setInstallTip(v => !v); return; }
    deferred.current = null;
    try {
      await ev.prompt();
      const { outcome } = await ev.userChoice;
      if (outcome === 'accepted') setInstalled(true);
    } catch { /* navegador sem userChoice */ }
  }

  return <main className="home">
    <div className="home-hero"><Landscape /></div>
    <div className="home-card">
      <div className="brand"><Logo /><span>Y<strong>gara</strong></span></div>
      <h1>Planeje e navegue expedições nos rios do Brasil</h1>
      <p>
        O Ygara traça o caminho da sua descida ou subida sobre o mapa dos
        rios, mostra onde a correnteza aperta e guarda corredeiras,
        acampamentos e pontos de apoio. Depois é só mandar o link para quem
        vai junto — e levar tudo no bolso, mesmo sem sinal.
      </p>
      <ul className="home-feats">
        <li>Trace o trajeto de embarque a desembarque com poucos toques</li>
        <li>Veja onde o rio corre mais e o nível da água nas estações</li>
        <li>Marque corredeiras, acampamentos e fotos ao longo do caminho</li>
        <li>Compartilhe por link — cada um vê tudo e leva a própria cópia</li>
        <li>Baixe a expedição e siga sua posição no mapa mesmo sem internet</li>
      </ul>
      {loading ? <p role="status">Verificando sessão…</p> : <>
        <div className="home-actions">
          <button className="primary" disabled={busy} onClick={() => void signIn()}>
            <Globe />Usar no navegador
          </button>
          <button className="btn" disabled={installed} onClick={() => void install()}>
            {installed ? <><Check />App instalado</> : <><Download />Baixar o app</>}
          </button>
        </div>
        {installTip && !installed && <p className="install-tip">
          {isIOS
            ? 'Para instalar: abra esta página no Safari, toque em Compartilhar e depois em «Adicionar à Tela de Início».'
            : 'Para instalar: abra o menu do navegador e toque em «Instalar app» ou «Adicionar à tela inicial».'}
        </p>}
        {user && invite !== 'approved' &&
          <p role="alert">Sua conta Google precisa de um e-mail verificado para usar o Ygara.</p>}
      </>}
      <p className="muted">
        No navegador, a entrada é com sua conta Google. Recebeu o link de uma
        expedição? Abra direto — dá para ver o mapa e os pontos sem entrar.
      </p>
    </div>
    <footer className="home-footer">
      <strong>Ygara.app — Software livre para explorar os rios brasileiros.</strong>
      <span>
        Uma ferramenta colaborativa para planejar, navegar e documentar
        expedições fluviais, construída por pessoas que amam os rios e
        acreditam que o conhecimento sobre eles deve ser compartilhado.
      </span>
    </footer>
  </main>;
}
