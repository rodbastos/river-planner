import { useEffect, useState } from 'react';
import { CircleUserRound, LogOut } from 'lucide-react';
import { GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged, type User } from 'firebase/auth';
import { auth, firebaseConfigured } from '../lib/firebase';
import { clearSessionUser } from '../store';

export default function AuthButton() {
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => {
    if (!auth) return;
    return onAuthStateChanged(auth, setUser);
  }, []);

  if (!firebaseConfigured || !auth) {
    return <span className="text-xs text-slate-400">modo offline</span>;
  }
  const a = auth;

  if (user && !user.isAnonymous) {
    return (
      <div className="account">
        <span className="truncate">
          {user.displayName ?? user.email}
        </span>
        <button
          onClick={() => { clearSessionUser(); void signOut(a); }}
          className="icon" title="Sair"
        >
          <LogOut />
        </button>
      </div>
    );
  }

  return (
    <button
      onClick={() => void signInWithPopup(a, new GoogleAuthProvider()).catch(console.error)}
      className="account" title="Entrar com Google"
    >
      <CircleUserRound /><span>Entrar</span>
    </button>
  );
}
