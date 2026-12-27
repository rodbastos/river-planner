import { useEffect, useState } from 'react';
import { GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged, type User } from 'firebase/auth';
import { auth, firebaseConfigured } from '../lib/firebase';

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

  if (user) {
    return (
      <div className="flex items-center gap-2">
        <span className="max-w-40 truncate text-xs text-slate-300">
          {user.isAnonymous ? 'anônimo' : user.displayName ?? user.email}
        </span>
        <button
          onClick={() => void signOut(a)}
          className="rounded bg-slate-700 px-2 py-1 text-xs text-slate-200 hover:bg-slate-600"
        >
          Sair
        </button>
      </div>
    );
  }

  return (
    <button
      onClick={() => void signInWithPopup(a, new GoogleAuthProvider()).catch(console.error)}
      className="rounded bg-sky-600 px-3 py-1 text-xs font-medium text-white hover:bg-sky-500"
    >
      Entrar com Google
    </button>
  );
}
