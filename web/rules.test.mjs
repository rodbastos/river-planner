// Regras do Firestore — acesso aberto a contas Google verificadas.
// Requer o emulador do Firestore:  firebase emulators:start --only firestore
// Roda com:  node --test rules.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, getDocs, query, collection, where } from 'firebase/firestore';

const env = await initializeTestEnvironment({
  projectId: 'demo-ygara',
  firestore: {
    host: '127.0.0.1',
    port: 8080,
    rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'),
  },
});

const google = { sign_in_provider: 'google.com' };
const verified = (uid, email) =>
  env.authenticatedContext(uid, { email, email_verified: true, firebase: google });
const unverified = (uid, email) =>
  env.authenticatedContext(uid, { email, email_verified: false, firebase: google });
const anon = () => env.unauthenticatedContext();

const expedition = (ownerId) => ({
  ownerId, name: 'Rio X', routeSource: 'bho6', linkAccess: true,
  putIn: null, takeOut: null, waypoints: [], metrics: null,
  routeJson: '{"type":"Feature","geometry":{"type":"LineString","coordinates":[[0,0],[1,1]]},"properties":{}}',
  profileJson: '{"raw":[100],"smooth":[100],"distKm":[0],"coords":[[0,0]]}',
});

test('qualquer conta verificada escreve a própria expedição; ninguém toca na dos outros', async () => {
  const ana = verified('ana', 'ana@x.com');
  const beto = verified('beto', 'beto@x.com');

  // Cria, lê e atualiza a própria — sem convite.
  const ref = doc(ana.firestore(), 'expeditions', 'exp1');
  await assertSucceeds(setDoc(ref, expedition('ana')));
  await assertSucceeds(getDoc(ref));
  await assertSucceeds(updateDoc(ref, { name: 'Rio Y' }));
  // ownerId não pode mudar na atualização; create com ownerId alheio falha.
  await assertFails(updateDoc(ref, { ownerId: 'beto' }));
  await assertFails(setDoc(doc(ana.firestore(), 'expeditions', 'exp2'), expedition('beto')));
  // Outro usuário não lê nem escreve o documento da Ana (leitura pública é
  // só pela function expedition_get).
  await assertFails(getDoc(doc(beto.firestore(), 'expeditions', 'exp1')));
  await assertFails(updateDoc(doc(beto.firestore(), 'expeditions', 'exp1'), { name: 'hack' }));
  await assertFails(deleteDoc(doc(beto.firestore(), 'expeditions', 'exp1')));
  // Sem profileJson (ou nulo) o documento não grava — expedição exige perfil.
  await assertFails(setDoc(doc(ana.firestore(), 'expeditions', 'exp3'),
    { ...expedition('ana'), profileJson: null }));
  await assertFails(setDoc(doc(ana.firestore(), 'expeditions', 'exp4'),
    { ...expedition('ana'), profileJson: '' }));
  // Beto lista só as próprias.
  await assertSucceeds(setDoc(doc(beto.firestore(), 'expeditions', 'expB'), expedition('beto')));
  const snap = await getDocs(query(collection(beto.firestore(), 'expeditions'),
    where('ownerId', '==', 'beto')));
  assert.deepEqual(snap.docs.map(d => d.id), ['expB']);
});

test('anônimo e e-mail não verificado não leem nem escrevem expedições', async () => {
  const db = anon().firestore();
  const unv = unverified('u', 'u@x.com').firestore();
  await assertFails(getDoc(doc(db, 'expeditions', 'exp1')));
  await assertFails(setDoc(doc(db, 'expeditions', 'x'), expedition('u')));
  await assertFails(getDoc(doc(unv, 'expeditions', 'exp1')));
  await assertFails(setDoc(doc(unv, 'expeditions', 'x'), expedition('u')));
  await assertFails(getDocs(query(collection(db, 'expeditions'))));
});
