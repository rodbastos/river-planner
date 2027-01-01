import type { User } from 'firebase/auth';

/**
 * Acesso ao beta aberto: basta uma conta Google com e-mail verificado —
 * não há convite nem aprovação manual. 'approved' = conta liberada;
 * 'none' = sem conta (ou e-mail não verificado, tratado como bloqueado
 * pelas regras/functions).
 */
export type InviteStatus = 'approved' | 'pending' | 'none';

export function inviteEmail(user: User): string | null {
  const email = user.email?.trim().toLowerCase();
  return email && user.emailVerified ? email : null;
}

export async function inviteStatus(user: User): Promise<InviteStatus> {
  return inviteEmail(user) ? 'approved' : 'none';
}
