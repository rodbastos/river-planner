import { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { auth } from './firebase';
import { inviteStatus, type InviteStatus } from './invite';

export interface Access {
  /** null enquanto a sessão e o convite ainda estão sendo verificados. */
  user: User | null;
  loading: boolean;
  /** 'none' = sem pedido; 'pending'/'approved' = estado do convite. */
  invite: InviteStatus;
  refresh: () => void;
}

/**
 * Estado de acesso da sessão: usuário Firebase + estado do convite.
 * `loading` cobre tanto a resolução do auth quanto a leitura do convite —
 * as entradas das rotas não redirecionam antes dele terminar.
 */
export function useAccess(): Access {
  const [user, setUser] = useState<User | null>(null);
  const [invite, setInvite] = useState<InviteStatus>('none');
  const [loading, setLoading] = useState(!!auth);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick(t => t + 1), []);

  useEffect(() => {
    if (!auth) { setLoading(false); return; }
    let cancelled = false;
    return onAuthStateChanged(auth, async (u) => {
      if (u && !u.isAnonymous) {
        const status = await inviteStatus(u).catch(() => 'none' as InviteStatus);
        if (cancelled) return;
        setUser(u);
        setInvite(status);
        setLoading(false);
      } else {
        if (cancelled) return;
        setUser(null);
        setInvite('none');
        setLoading(false);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);

  return { user, loading, invite, refresh };
}
